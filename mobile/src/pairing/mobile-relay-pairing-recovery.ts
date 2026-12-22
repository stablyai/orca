import { Platform } from 'react-native'
import { randomV4Uuid } from '../platform/random-v4-uuid'
import type {
  DeviceCredentialInstalled,
  PairingGetEndpointsResult
} from '../../../src/shared/remote-runtime/relay/mobile-relay-credential-contract'
import { loadHosts, savePairedHost } from '../host-catalog/host-store'
import {
  promotePairingJournalCredential,
  readMobileRelayCredentialBundle,
  writeMobileRelayCredentialBundle
} from '../host-credentials/mobile-relay-credential-bundle'
import { resolvePairingInviteThroughDirector } from './mobile-relay-invite-director'
import type { MobileRelayPairingJournal } from './mobile-relay-pairing-journal'
import {
  claimMobileRelayPairingJournalPublication,
  clearMobileRelayPairingJournal,
  loadMobileRelayPairingJournal,
  updateMobileRelayPairingJournal
} from './mobile-relay-pairing-journal-store'
import {
  connectMobileRelayForPairing,
  type PairingCandidateClient
} from './mobile-relay-physical-client'
import { isExplicitCredentialRejection } from '../transport/relay/relay-credential-eligibility'
import { createRecoveringPairingRelayCandidate } from './pairing-relay-candidate'
import {
  assertCommittedInstall,
  type CommittedRelayPairing,
  journalHostSaver,
  recoveryCredentials,
  recoverySource,
  rotatedAfterPairing,
  relayHost
} from './pairing-relay-host'
import {
  relayCredentialProvision,
  relayPairingEndpointsRead
} from './mobile-relay-pairing-operations'

export type MobileRelayPairingRecoveryResult = 'none' | 'recovered' | 'deferred' | 'abandoned'

type RecoveryDependencies = {
  loadJournal: typeof loadMobileRelayPairingJournal
  updateJournal: typeof updateMobileRelayPairingJournal
  clearJournal: typeof clearMobileRelayPairingJournal
  claimJournal: typeof claimMobileRelayPairingJournalPublication
  readCredentialBundle: typeof readMobileRelayCredentialBundle
  writeCredentialBundle: typeof writeMobileRelayCredentialBundle
  loadHosts: typeof loadHosts
  savePairedHost: typeof savePairedHost
  connectRelay: typeof connectMobileRelayForPairing
  resolveInviteDirector: typeof resolvePairingInviteThroughDirector
  newConfirmationId: () => string
  now: () => number
  platform: string
}

const defaultDependencies: RecoveryDependencies = {
  loadJournal: loadMobileRelayPairingJournal,
  updateJournal: updateMobileRelayPairingJournal,
  clearJournal: clearMobileRelayPairingJournal,
  claimJournal: claimMobileRelayPairingJournalPublication,
  readCredentialBundle: readMobileRelayCredentialBundle,
  writeCredentialBundle: writeMobileRelayCredentialBundle,
  loadHosts,
  savePairedHost,
  connectRelay: connectMobileRelayForPairing,
  resolveInviteDirector: resolvePairingInviteThroughDirector,
  newConfirmationId: randomV4Uuid,
  now: Date.now,
  platform: Platform.OS
}

// Allow another invite lifetime after expiry so brief outages do not discard recoverable journals.
const ABANDON_GRACE_MS = 10 * 60 * 1000

let recoveryPromise: Promise<MobileRelayPairingRecoveryResult> | null = null

export function recoverMobileRelayPairing(
  overrides: Partial<RecoveryDependencies> = {}
): Promise<MobileRelayPairingRecoveryResult> {
  if (recoveryPromise) {
    return recoveryPromise
  }
  const dependencies = { ...defaultDependencies, ...overrides }
  recoveryPromise = runRecovery(dependencies).finally(() => {
    recoveryPromise = null
  })
  return recoveryPromise
}

// Bound the wait without blocking a new scan; stale recovery loses journal ownership when superseded.
export async function settleMobileRelayPairingRecovery(
  timeoutMs: number,
  overrides: Partial<RecoveryDependencies> = {}
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    recoverMobileRelayPairing(overrides).catch(() => {}),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs)
    })
  ])
  clearTimeout(timer)
}

async function runRecovery(
  dependencies: RecoveryDependencies
): Promise<MobileRelayPairingRecoveryResult> {
  if (dependencies.platform === 'web') {
    return 'none'
  }
  let journal: MobileRelayPairingJournal | null
  let bundle: Awaited<ReturnType<typeof recoverySource>>
  try {
    journal = await dependencies.loadJournal()
    if (!journal) {
      return 'none'
    }
    bundle =
      !journal.metadata.published &&
      !journal.metadata.winner &&
      !journal.metadata.authorizationMode &&
      journal.metadata.relay.inviteExpiresAt + ABANDON_GRACE_MS <= dependencies.now()
        ? 'abandoned'
        : await recoverySource(journal, dependencies)
  } catch {
    return 'deferred'
  }
  if (bundle === 'deferred') {
    return 'deferred'
  }
  if (bundle === 'published') {
    return clearPublishedJournal(journal.metadata.journalId, dependencies)
  }
  if (bundle === 'abandoned') {
    await dependencies.clearJournal(journal.metadata.journalId).catch(() => {})
    return 'abandoned'
  }
  const credentials = recoveryCredentials(journal, bundle, dependencies.now())
  // Track committed status separately so local publication failure cannot discard the only durable recovery record.
  let observedCommitted = false
  let rejectedCredentials = 0
  for (const credential of credentials) {
    let client: PairingCandidateClient | null = null
    try {
      client =
        credential.kind === 'invite'
          ? createInviteClient(journal, dependencies, (next) => {
              journal = next
            })
          : dependencies.connectRelay({
              relay: { ...journal.metadata.relay, inviteToken: journal.secrets.inviteToken },
              deviceToken: journal.secrets.deviceToken,
              desktopPublicKeyB64: journal.metadata.host.publicKeyB64,
              credential: credential.token,
              expectedCredentialKind: 'resume'
            })
      // A resume confirmation is bound to a single Relay connection, unlike the install id.
      const confirmId = credential.kind === 'resume' ? dependencies.newConfirmationId() : undefined
      let endpoints = await getRecoveryStatus(client, journal, confirmId)
      if (credential.kind === 'invite' && endpoints.installStatus?.state === 'not-found') {
        journal = await transitionToInviteAuthorization(journal, dependencies)
        const installReply = await relayCredentialProvision.request(client, {
          reqId: journal.metadata.installReqId,
          newResumeTokenHash: journal.metadata.pendingResumeTokenHash
        })
        const installed = relayCredentialProvision.interpret(installReply)
        endpoints = await getRecoveryStatus(client, journal)
        assertCommittedInstall(endpoints.installStatus, installed)
      }
      if (endpoints.installStatus?.state === 'committed') {
        observedCommitted = true
        const rotated = rotatedAfterPairing(journal, bundle, credential, endpoints)
        return await publishCommitted(journal, endpoints, dependencies, { rotated, bundle })
      }
    } catch (error) {
      // Why: ambiguous pairing state advances only by credential priority and
      // authoritative status; a transport failure never rewrites the journal.
      if (isExplicitCredentialRejection(error)) {
        rejectedCredentials++
      }
    } finally {
      client?.close()
    }
  }
  // Abandon uncommitted journals only after all credentials are rejected or invite expiry plus outage grace.
  // A known committed install must retain its journal for local persistence retry.
  if (
    !observedCommitted &&
    (rejectedCredentials === credentials.length ||
      journal.metadata.relay.inviteExpiresAt + ABANDON_GRACE_MS <= dependencies.now())
  ) {
    await dependencies.clearJournal(journal.metadata.journalId).catch(() => {})
    return 'abandoned'
  }
  return 'deferred'
}

function createInviteClient(
  journal: MobileRelayPairingJournal,
  dependencies: RecoveryDependencies,
  replaceJournal: (journal: MobileRelayPairingJournal) => void
): PairingCandidateClient {
  return createRecoveringPairingRelayCandidate({
    journal,
    connect: (relay) =>
      dependencies.connectRelay({
        relay,
        deviceToken: journal.secrets.deviceToken,
        desktopPublicKeyB64: journal.metadata.host.publicKeyB64
      }),
    resolveDirector: (relay) => dependencies.resolveInviteDirector({ relay }),
    persistMove: async (relay) => {
      const next = {
        ...journal,
        metadata: {
          ...journal.metadata,
          relay: {
            ...journal.metadata.relay,
            cellUrl: relay.cellUrl,
            assignmentEpoch: relay.assignmentEpoch
          }
        }
      }
      await dependencies.updateJournal(journal.metadata.journalId, () => next.metadata)
      replaceJournal(next)
    },
    now: dependencies.now
  })
}

async function getRecoveryStatus(
  client: PairingCandidateClient,
  journal: MobileRelayPairingJournal,
  resumeConfirmReqId?: string
) {
  const reply = await relayPairingEndpointsRead.request(client, {
    installReqId: journal.metadata.installReqId,
    ...(resumeConfirmReqId ? { resumeConfirmReqId } : {})
  })
  return relayPairingEndpointsRead.interpret(reply)
}

async function transitionToInviteAuthorization(
  journal: MobileRelayPairingJournal,
  dependencies: RecoveryDependencies
): Promise<MobileRelayPairingJournal> {
  const next: MobileRelayPairingJournal = {
    ...journal,
    metadata: { ...journal.metadata, winner: 'relay', authorizationMode: 'relay-basis' }
  }
  // Why: the branch change becomes durable only after authoritative not-found.
  await dependencies.updateJournal(journal.metadata.journalId, () => next.metadata)
  return next
}

// Once the pairing is saved, retry only journal cleanup. Replaying the save can erase a newer refusal.
async function clearPublishedJournal(
  journalId: string,
  dependencies: RecoveryDependencies
): Promise<MobileRelayPairingRecoveryResult> {
  try {
    await dependencies.clearJournal(journalId)
    return 'recovered'
  } catch {
    return 'deferred'
  }
}

async function publishCommitted(
  journal: MobileRelayPairingJournal,
  endpoints: PairingGetEndpointsResult,
  dependencies: RecoveryDependencies,
  committed: CommittedRelayPairing
): Promise<MobileRelayPairingRecoveryResult> {
  if (endpoints.installStatus?.state !== 'committed') {
    throw new Error('relay pairing recovery was not committed')
  }
  const installed = endpoints.installStatus.result
  const release = await dependencies.claimJournal(journal.metadata.journalId)
  try {
    // A device-key login can replace the bearer while the Relay request is pending.
    const latest = await recoverySource(journal, dependencies, committed)
    if (typeof latest === 'string' || !endpoints.relay) {
      return latest === 'published'
        ? await clearPublishedJournal(journal.metadata.journalId, dependencies)
        : 'deferred'
    }
    if (!committed.rotated) {
      await writeCommitted(journal, installed, dependencies)
    }
    const save = journalHostSaver(journal.metadata.journalId, dependencies)
    await save(relayHost(journal, endpoints.relay))
    return await clearPublishedJournal(journal.metadata.journalId, dependencies)
  } finally {
    release()
  }
}

async function writeCommitted(
  journal: MobileRelayPairingJournal,
  installed: DeviceCredentialInstalled,
  dependencies: RecoveryDependencies
): Promise<void> {
  const reconciledJournal: MobileRelayPairingJournal = {
    ...journal,
    metadata: {
      ...journal.metadata,
      winner: installed.authorizationMode === 'authenticated-direct' ? 'direct' : 'relay',
      authorizationMode: installed.authorizationMode
    }
  }
  if (journal.metadata.authorizationMode !== installed.authorizationMode) {
    await dependencies.updateJournal(journal.metadata.journalId, () => reconciledJournal.metadata)
  }
  await dependencies.writeCredentialBundle(
    promotePairingJournalCredential({ journal: reconciledJournal, installed })
  )
}

export function resetMobileRelayPairingRecoveryForTests(): void {
  recoveryPromise = null
}
