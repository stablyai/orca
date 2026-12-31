import { requireFreshDaemonLaunch } from './daemon-restart-teardown'
export { requireFreshDaemonLaunch }
import { getDaemonRuntimeDirPath } from '../../launch/daemon-launch-paths'
import { readVerifiedDaemonPid } from '../../endpoint/identity/daemon-pid-identity'
import {
  discoverRetiredMacPrimaries,
  recoverConfirmedMacPrimaries
} from '../../executable-host/macos/macos-retired-primary'
import {
  sameRetiredMacPrimaries,
  type RestartDaemonResult,
  type RestartOptions
} from './daemon-restart-state'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import { getLocalPtyProvider } from '../../../providers/pty/registry'
import { recoverRetiredMacDaemonOwner } from '../../executable-host/macos/macos-retired-daemon-recovery'
import { cleanupDaemonForProtocol } from '../../launch/daemon-protocol-cleanup'
import type { OrphanedDaemonCleanupResult } from '../../launch/daemon-spawner-types'
import * as probes from '../../launch/daemon-cleanup-probes'
import {
  DaemonConnectTimeoutError,
  DaemonHelloTimeoutError,
  readDaemonConnectionErrorCode
} from '../../protocol/daemon-connection-error'
import * as procInspect from '../../endpoint/identity/daemon-process-inspection'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import * as lazyRelay from '../../provider-relay/lazy-relay-daemon-host'
import * as relayChannel from '../../../provider-relay/provider-relay-channel'
import type { DaemonClient } from '../../transport/client/daemon-client'
import {
  getDaemonProvider,
  getDaemonSpawner,
  canStartDeferredDaemonForManualRestart,
  getInFlightDaemonProviderInit,
  startDeferredDaemonForManualRestart,
  waitForDrainingDaemonInits
} from './daemon-provider-state'
import { inventoriesCurrentDaemon } from './daemon-provider-routing'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import {
  sameEndpointIdentity,
  type DaemonPidOwner
} from '../../endpoint/identity/daemon-endpoint-incarnation'
import {
  assertDaemonEndpointOwner,
  DaemonEndpointOwnershipError
} from '../../launch/daemon-endpoint-adoption'
import { SilentDaemonAnsweredError } from '../../launch/silent-daemon'
import { reclaimPreviousBootDaemonPid } from '../../launch/daemon-replacement-preflight'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath
} from '../../launch/daemon-spawner'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { DegradedDaemonPtyProvider } from '../routing/degraded-daemon-pty-provider'
import { hasErrorCode } from '#shared/errors/errno-code'
import { errorMessage } from '#shared/errors/error-message'

export function endProviderRelaysOfStoppedHost(client: DaemonClient | null): void {
  if (client && relayChannel.providerRelayChannelBound(client)) {
    relayChannel.providerRelayChannel(client).hostStopped()
  }
}

export function currentRestartRelay() {
  const client = lazyRelay.currentLazyRelayClient()
  const identity = client?.getDaemonIdentity()
  return client && identity ? { client, identity } : null
}

type RestartRelay = ReturnType<typeof currentRestartRelay>

export async function discoverRestartRelay(runtimeDir: string) {
  try {
    await lazyRelay.adoptExistingLazyRelayClients(runtimeDir)
    return {
      relay: currentRestartRelay(),
      incomplete: lazyRelay.isCurrentRelayAdoptionIncomplete()
    }
  } catch {
    return { relay: null, incomplete: true }
  }
}

export async function verifyRestartRelay(
  runtimeDir: string,
  relay: RestartRelay,
  confirmed?: DaemonEndpointIdentity
): Promise<boolean> {
  if (!confirmed || !relay || !sameEndpointIdentity(confirmed, relay.identity)) {
    throw new DaemonEndpointOwnershipError('The provider relay changed before restart')
  }
  try {
    await assertDaemonEndpointOwner(lazyRelay.relayRuntimeDirFor(runtimeDir), confirmed, false)
    return true
  } catch (error) {
    if (
      error instanceof DaemonHelloTimeoutError ||
      readDaemonConnectionErrorCode(error) === 'connect_timeout' ||
      probes.isIdleCleanupDisconnectError(error) ||
      hasErrorCode(error, 'ETIMEDOUT')
    ) {
      const current = currentRestartRelay()
      if (current && !sameEndpointIdentity(confirmed, current.identity)) {
        throw new DaemonEndpointOwnershipError('The provider relay changed before restart')
      }
      return false
    }
    throw error
  }
}

/** Check before retiring other approved jobs. Cleanup independently verifies the process before signaling. */
export async function verifyRestartPrimary(
  runtimeDir: string,
  owner: DaemonEndpointIdentity,
  endpointMayBeGone: boolean,
  ownedLaunchNonce?: string,
  onLiveOwnerObserved?: (owner: DaemonPidOwner) => void
): Promise<void> {
  try {
    await assertDaemonEndpointOwner(runtimeDir, owner, endpointMayBeGone, onLiveOwnerObserved)
  } catch (error) {
    const isSilent =
      error instanceof DaemonHelloTimeoutError || error instanceof DaemonConnectTimeoutError
    if (!isSilent || ownedLaunchNonce !== owner.launchNonce) {
      throw error
    }
    const record = await probes.readPidRecord(getDaemonPidPath(runtimeDir))
    if (!record || !sameEndpointIdentity(owner, record.owner)) {
      if (record && procInspect.inspectProcessLiveness(record.owner.pid).status !== 'exited') {
        onLiveOwnerObserved?.(record.owner)
      }
      throw new DaemonEndpointOwnershipError('Terminal restart could not verify the hung daemon')
    }
  }
}

/** Stops only the current protocol relay generation while preserving older kept relay clients. */
export async function cleanupCurrentProtocolRelayDaemon(
  runtimeDir: string,
  isCanceled: () => boolean,
  approved: RestartRelay
): Promise<{ killedCount: number; failure?: 'stale' | 'partial' }> {
  const relayDir = lazyRelay.relayRuntimeDirFor(runtimeDir)
  if (!approved) {
    await reclaimPreviousBootDaemonPid(
      getDaemonPidPath(relayDir),
      getDaemonSocketPath(relayDir),
      isCanceled
    )
  }
  let relayStopped = false
  let stoppedRelayCount = 0
  const relayCleanup = await cleanupDaemonForProtocol(
    relayDir,
    PROTOCOL_VERSION,
    approved?.identity,
    {
      isCanceled,
      idleOnly: !approved,
      onTargetStopped: (info) => {
        relayStopped = true
        stoppedRelayCount = info?.killedRelayCount ?? 0
      }
    }
  ).catch((error: unknown) => {
    const msg = errorMessage(error)
    probes.safeCallback(() =>
      console.warn(`[daemon] Provider-relay daemon cleanup failed during restart: ${msg}`)
    )
    return error instanceof DaemonEndpointOwnershipError ? ('stale' as const) : ('partial' as const)
  })
  const releaseApprovedRelay = (client: DaemonClient): void => {
    lazyRelay.releaseCurrentLazyRelayClient(client)
    endProviderRelaysOfStoppedHost(client)
  }
  const approvedStillBound = (relay: NonNullable<RestartRelay>): boolean => {
    const host = relay.client.getDaemonIdentity() ?? relay.client.getLastHelloDaemonIdentity?.()
    return !host || sameEndpointIdentity(host, relay.identity)
  }
  if (typeof relayCleanup === 'string') {
    if (approved && relayStopped) {
      if (approvedStillBound(approved)) {
        releaseApprovedRelay(approved.client)
      }
      return { killedCount: stoppedRelayCount, failure: relayCleanup }
    }
    return { killedCount: 0, failure: relayCleanup }
  }
  if (!approved && !relayCleanup.cleaned) {
    const stale = relayCleanup.idleOutcome === 'busy' || relayCleanup.idleOutcome === 'replaced'
    return { killedCount: 0, failure: stale ? 'stale' : 'partial' }
  }
  const killedCount = relayCleanup.cleaned
    ? (relayCleanup.killedRelayCount ?? stoppedRelayCount)
    : relayStopped
      ? stoppedRelayCount
      : 0
  if (approved) {
    const current = currentRestartRelay()
    if (!relayCleanup.cleaned || !approvedStillBound(approved)) {
      return { killedCount, failure: 'stale' }
    }
    releaseApprovedRelay(approved.client)
    if (current && !sameEndpointIdentity(current.identity, approved.identity)) {
      return { killedCount, failure: 'stale' }
    }
  }
  return { killedCount }
}

export async function retryRelayRestart(
  runtimeDir: string,
  confirmed: DaemonEndpointIdentity | undefined,
  isCanceled: () => boolean
): Promise<RestartDaemonResult> {
  const { relay, incomplete } = await discoverRestartRelay(runtimeDir)
  if (incomplete || isCanceled()) {
    return { status: 'partial', killedCount: 0 }
  }
  if (relay && (!confirmed || !sameEndpointIdentity(confirmed, relay.identity))) {
    return {
      status: 'confirmation-required',
      adopted: relay.identity,
      adoptedRelay: relay.identity,
      killedCount: 0
    }
  }
  if (relay && !(await verifyRestartRelay(runtimeDir, relay, confirmed))) {
    return { status: 'partial', killedCount: 0 }
  }
  const { killedCount, failure } = await cleanupCurrentProtocolRelayDaemon(
    runtimeDir,
    isCanceled,
    relay
  )
  return { status: failure ?? 'restarted', killedCount }
}

export async function recoverRetiredJobsForRestart(
  runtimeDir: string,
  owner: DaemonEndpointIdentity,
  isCanceled: () => boolean
): Promise<void> {
  await recoverRetiredMacDaemonOwner(runtimeDir, { owner, isCanceled }).catch((error: unknown) => {
    console.warn(`[daemon] Retired macOS terminal service recovery failed: ${errorMessage(error)}`)
  })
}

/** The recorded daemon a failed start left running: ending its work needs the user's confirmation. */
export async function findUnansweringDaemon(
  runtimeDir: string
): Promise<DaemonEndpointIdentity | null> {
  const record = await readVerifiedDaemonPid(
    runtimeDir,
    getDaemonSocketPath(runtimeDir),
    getDaemonTokenPath(runtimeDir)
  )
  return record?.launchNonce && record.startedAtMs !== null
    ? { pid: record.pid, startedAtMs: record.startedAtMs, launchNonce: record.launchNonce }
    : null
}

/** Preparation replaces the confirmed daemon, unless that daemon recovered and was adopted. */
export function confirmedDaemonLeftToReplace(
  { confirmedDaemon }: RestartOptions,
  started: boolean,
  current: DaemonPtyAdapter
): DaemonEndpointIdentity | undefined {
  const running = started ? current.getLastAuthenticatedDaemonIdentity() : confirmedDaemon
  return confirmedDaemon && running && sameEndpointIdentity(running, confirmedDaemon)
    ? confirmedDaemon
    : undefined
}

const askAgain = (
  { confirmedDaemon }: RestartOptions,
  retired: RestartOptions['confirmedRetired']
): Extract<RestartDaemonResult, { status: 'confirmation-required' }> => ({
  status: 'confirmation-required',
  killedCount: 0,
  adopted: confirmedDaemon,
  retired
})

/** Resolves null when a daemon confirmed as silent answered, which leaves it running. */
const stopConfirmedDaemon = (
  { confirmedDaemon, onlyIfSilent }: RestartOptions,
  isCanceled: () => boolean
): Promise<OrphanedDaemonCleanupResult | null> | null =>
  confirmedDaemon
    ? cleanupDaemonForProtocol(getDaemonRuntimeDirPath(), PROTOCOL_VERSION, confirmedDaemon, {
        isCanceled,
        ownedLaunchNonce: confirmedDaemon.launchNonce,
        onlyIfSilent,
        waitForProcessExit: true
      }).catch((error: unknown): null => {
        if (error instanceof SilentDaemonAnsweredError) {
          return null
        }
        throw error
      })
    : null

type RestartPreparation =
  | Extract<RestartDaemonResult, { status: 'confirmation-required' }>
  | {
      started: boolean
      deferredKills: number
      retired: RestartOptions['confirmedRetired']
      preserved?: RestartOptions['confirmedRetired']
    }

/** Only older daemons were adopted, so the installed provider stands in for a current one that never answered. */
const hasStandInProvider = (): boolean => {
  const provider = getDaemonProvider()
  return provider !== null && !inventoriesCurrentDaemon(provider)
}

/** Ends only the confirmed daemon; the adopted older ones keep their terminals and chats. */
async function stopSilentBesideOlder(
  options: RestartOptions,
  retired: RestartOptions['confirmedRetired'],
  isCanceled: () => boolean
): Promise<RestartPreparation> {
  if (!hasStandInProvider()) {
    return askAgain(options, retired)
  }
  const { relay } = await discoverRestartRelay(getDaemonRuntimeDirPath())
  if (retired || relay) {
    // The silent question named neither, so ask about them before anything ends.
    return { ...askAgain(options, retired), adoptedRelay: relay?.identity }
  }
  const stopped = await stopConfirmedDaemon(options, isCanceled)
  return stopped?.cleaned
    ? { started: false, deferredKills: stopped.killedCount, retired }
    : askAgain(options, retired)
}

export async function prepareDaemonRestart(
  installed: boolean,
  options: RestartOptions,
  isRestartCanceled: () => boolean
): Promise<RestartPreparation> {
  if (!installed) {
    await getInFlightDaemonProviderInit()
  }
  const targeted = options.expectedDaemonPid !== undefined
  const start = !installed && !targeted && canStartDeferredDaemonForManualRestart()
  if (start && !(await waitForDrainingDaemonInits())) {
    throw new Error('Previous terminal daemon startup is still stopping; try again in a moment')
  }
  if (isRestartCanceled()) {
    throw new Error('Daemon restart canceled during shutdown')
  }
  let retired = targeted ? undefined : await discoverRetiredMacPrimaries()
  let preserved: typeof retired
  if (options.onlyIfSilent && !start) {
    return stopSilentBesideOlder(options, retired, isRestartCanceled)
  }
  if (
    (options.confirmedRetired || options.confirmedDaemon) &&
    !sameRetiredMacPrimaries(retired, options.confirmedRetired)
  ) {
    throw new DaemonEndpointOwnershipError(
      'The retired macOS terminal service changed before restart'
    )
  }
  if (!start) {
    if (options.confirmedRetired && !options.confirmedDaemon) {
      throw new DaemonEndpointOwnershipError('Terminal service changed during restart')
    }
    return { started: false, deferredKills: 0, retired }
  }
  if (retired && !options.confirmedRetired) {
    return { status: 'confirmation-required', killedCount: 0, adopted: undefined, retired }
  }
  if (options.confirmedRetired) {
    const recovery = await recoverConfirmedMacPrimaries(
      getDaemonRuntimeDirPath(),
      options.confirmedRetired,
      isRestartCanceled
    )
    retired = preserved = recovery.preserved
  }
  if (isRestartCanceled()) {
    throw new Error('Daemon restart canceled during shutdown')
  }
  const runtimeDir = getDaemonRuntimeDirPath()
  const stopped = await stopConfirmedDaemon(options, isRestartCanceled)
  if (options.onlyIfSilent && !stopped?.cleaned) {
    return askAgain(options, retired)
  }
  const local = getLocalPtyProvider()
  const countLocalTerminals = async (): Promise<number> =>
    local instanceof LocalPtyProvider ? (await local.listProcesses()).length : 0
  const localTerminalCount = await countLocalTerminals()
  if (isRestartCanceled()) {
    throw new Error('Daemon restart canceled during shutdown')
  }
  let provider: Awaited<ReturnType<typeof startDeferredDaemonForManualRestart>>
  try {
    // Without an endpoint cleanup stops nothing, so the start replaces the confirmed daemon itself.
    provider = await startDeferredDaemonForManualRestart(
      stopped?.cleaned ? undefined : options.confirmedDaemon
    )
  } catch (error) {
    // One confirmation is enough: a confirmed restart that fails reports the failure.
    const adopted =
      options.confirmedDaemon || isRestartCanceled()
        ? null
        : await findUnansweringDaemon(runtimeDir)
    if (!adopted) {
      throw error
    }
    return { status: 'confirmation-required', killedCount: 0, adopted, retired }
  }
  if (isRestartCanceled()) {
    throw new Error('Daemon restart canceled during shutdown')
  }
  if (!provider) {
    throw new Error('Failed to start terminal daemon')
  }
  const handle = getDaemonSpawner()?.getHandle() ?? null
  if (!handle?.adopted && !handle?.inheritedSessions) {
    if (provider instanceof DegradedDaemonPtyProvider) {
      throw new Error('The terminal daemon is still in degraded mode')
    }
    requireFreshDaemonLaunch(handle)
  }
  const deferredKills =
    (stopped?.killedCount ?? 0) + localTerminalCount - (await countLocalTerminals())
  return { started: true, deferredKills, retired, preserved }
}
