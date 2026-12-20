// Host-minted Ed25519 turn-origin attestations so hooks and agents can verify who sent a turn
// without exposing any secret token. Private key stays strictly in main-process memory.

import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
  type KeyObject
} from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  AgentJournalMessageItem,
  AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  canonicalTurnOriginMessage,
  type OrcaMessageOrigin,
  type OrcaMessageOriginSender,
  type SignedTurnOriginAttestation,
  type TurnOriginPayload
} from '../../../shared/agent-session/journal/agent-session-message-origin'
import type { Bot } from '../../../shared/bot-types'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { botMessageTypist } from '../../bots/bot-typed-in-orca'

type HostTurnOriginKeyPair = {
  privateKey: KeyObject
  publicKey: KeyObject
  publicKeySpkiBase64: string
}

const MAX_RECORDED_SESSION_ORIGINS = 1_024
let cachedKeyPair: HostTurnOriginKeyPair | null = null
const activeTurnOriginBySession = new Map<string, SignedTurnOriginAttestation>()

function ensureHostTurnOriginKeyPair(): HostTurnOriginKeyPair {
  if (!cachedKeyPair) {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const spki = publicKey.export({ format: 'der', type: 'spki' })
    cachedKeyPair = {
      privateKey,
      publicKey,
      publicKeySpkiBase64: Buffer.from(spki).toString('base64')
    }
  }
  return cachedKeyPair
}

/** Public SPKI verification key (base64); safe to share with hooks, never a secret token. */
export function getHostTurnOriginPublicKey(): string {
  return ensureHostTurnOriginKeyPair().publicKeySpkiBase64
}

/** Deterministic, path-traversal-safe path for a session's host-written turn origin attestation. */
export function turnOriginFilePath(userDataPath: string, sessionId: string): string {
  const hash = createHash('sha256').update(sessionId).digest('hex')
  return join(userDataPath, 'turn-origins', `${hash}.json`)
}

/**
 * Classifies who sent a turn exclusively from host-written journal and submission fields.
 * Never trusts prompt text, and fails closed to non-human when proof of a person send is absent.
 */
export function classifyTurnOrigin(
  body: AgentJournalMessageItem,
  submission: Pick<AgentJournalSubmission, 'source' | 'origin' | 'queuedMessageId'> | undefined,
  bot?: Pick<Bot, 'shares'> | null
): { origin: OrcaMessageOrigin; sender: OrcaMessageOriginSender } {
  if (body.origin === 'connector' || body.connectorDelivery || body.connectorConversation) {
    return {
      origin: 'connector',
      sender: {
        kind: 'connector',
        verified: false,
        ...(body.asker?.name ? { name: body.asker.name } : {}),
        ...(body.connectorConversation?.source
          ? { source: body.connectorConversation.source }
          : body.connectorDelivery?.conversation.source
            ? { source: body.connectorDelivery.conversation.source }
            : {})
      }
    }
  }
  if (body.origin === 'automation-run' || body.automationRun) {
    const isWebhook =
      body.automationRun?.event?.source === 'webhook' || body.triggeredBy?.source === 'webhook'
    return {
      origin: isWebhook ? 'webhook' : 'automation',
      sender: {
        kind: isWebhook ? 'webhook' : 'automation',
        verified: false,
        ...(body.automationRun?.automation.id
          ? { automationId: body.automationRun.automation.id }
          : {}),
        ...(body.automationRun?.automation.name
          ? { name: body.automationRun.automation.name }
          : {}),
        ...(body.triggeredBy?.source ? { source: body.triggeredBy.source } : {})
      }
    }
  }
  if (body.from) {
    const first = body.from.senders[0]
    return {
      origin: 'bot',
      sender: {
        kind: 'bot',
        verified: false,
        ...(first?.botId ? { botId: first.botId } : {}),
        ...(first?.name ? { name: first.name } : {})
      }
    }
  }
  if (
    body.origin === 'bot-created' ||
    body.origin === 'took-over' ||
    body.origin === 'restart-continuation'
  ) {
    return {
      origin: 'automation',
      sender: { kind: 'orca', verified: false, source: body.origin }
    }
  }
  if (body.typedBy?.by === 'agent') {
    return {
      origin: 'bot',
      sender: {
        kind: 'bot',
        verified: false,
        ...(body.typedBy.deviceId ? { deviceId: body.typedBy.deviceId } : {})
      }
    }
  }
  if (body.memorySource) {
    const isWebhook = body.triggeredBy?.source === 'webhook'
    return {
      origin: isWebhook ? 'webhook' : 'automation',
      sender: {
        kind: isWebhook ? 'webhook' : 'automation',
        verified: false,
        name: body.memorySource,
        ...(body.triggeredBy?.source ? { source: body.triggeredBy.source } : {})
      }
    }
  }
  const userSubmitted =
    submission !== undefined &&
    (submission.source?.kind === 'user' ||
      (submission.source === undefined && submission.origin === 'client'))
  const personSend =
    userSubmitted &&
    (submission.queuedMessageId === undefined ||
      body.typedBy?.by === 'host' ||
      body.typedBy?.by === 'device')
  if (personSend) {
    if (body.typedBy?.by === 'host') {
      return {
        origin: 'human',
        sender: { kind: 'owner', verified: true }
      }
    }
    if (body.typedBy?.by === 'device') {
      const typist = botMessageTypist(bot ?? null, body.typedBy)
      const kind = typist === 'owner' ? 'owner' : typist !== null ? 'teammate' : 'paired-device'
      return {
        origin: 'human',
        sender: {
          kind,
          verified: false,
          deviceId: body.typedBy.deviceId,
          ...(body.typedBy.accountId ? { accountId: body.typedBy.accountId } : {}),
          ...(body.typedBy.account ? { name: body.typedBy.account } : {})
        }
      }
    }
    return {
      origin: 'human',
      sender: { kind: 'paired-device', verified: false }
    }
  }
  // Fail closed: host continuations or unattributed turns never claim human authority.
  return {
    origin: 'automation',
    sender: { kind: 'orca', verified: false }
  }
}

export function signTurnOrigin(
  payload: TurnOriginPayload,
  keyPair: HostTurnOriginKeyPair = ensureHostTurnOriginKeyPair()
): SignedTurnOriginAttestation {
  const data = Buffer.from(canonicalTurnOriginMessage(payload), 'utf8')
  const signature = sign(null, data, keyPair.privateKey).toString('base64')
  return {
    payload,
    signature,
    algorithm: 'ed25519',
    publicKey: keyPair.publicKeySpkiBase64
  }
}

export function verifyTurnOriginAttestation(
  attestation: SignedTurnOriginAttestation,
  expectedPublicKeySpkiBase64: string = getHostTurnOriginPublicKey()
): { valid: true; payload: TurnOriginPayload } | { valid: false; reason: string } {
  if (attestation.algorithm !== 'ed25519') {
    return { valid: false, reason: 'Unsupported attestation algorithm.' }
  }
  if (attestation.publicKey !== expectedPublicKeySpkiBase64) {
    return { valid: false, reason: 'Attestation public key does not match host key.' }
  }
  try {
    const publicKey = createPublicKey({
      key: Buffer.from(expectedPublicKeySpkiBase64, 'base64'),
      format: 'der',
      type: 'spki'
    })
    const data = Buffer.from(canonicalTurnOriginMessage(attestation.payload), 'utf8')
    const signature = Buffer.from(attestation.signature, 'base64')
    if (!verify(null, data, publicKey, signature)) {
      return { valid: false, reason: 'Attestation signature is invalid.' }
    }
    return { valid: true, payload: attestation.payload }
  } catch {
    return { valid: false, reason: 'Attestation signature verification failed.' }
  }
}

/** Records and signs the active turn's origin in memory and atomically writes the per-session file. */
export async function recordSessionTurnOrigin(input: {
  sessionId: string
  clientMessageId: string
  body: AgentJournalMessageItem
  submission?: Pick<AgentJournalSubmission, 'source' | 'origin' | 'queuedMessageId'>
  bot?: Pick<Bot, 'shares'> | null
  userDataPath?: string
  now?: number
}): Promise<SignedTurnOriginAttestation> {
  const { origin, sender } = classifyTurnOrigin(input.body, input.submission, input.bot)
  const attestation = signTurnOrigin({
    version: 1,
    sessionId: input.sessionId,
    clientMessageId: input.clientMessageId,
    origin,
    sender,
    issuedAt: input.now ?? Date.now()
  })
  if (input.userDataPath) {
    const targetPath = turnOriginFilePath(input.userDataPath, input.sessionId)
    const dir = join(input.userDataPath, 'turn-origins')
    const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await writeFile(tmpPath, JSON.stringify(attestation), { encoding: 'utf8', mode: 0o600 })
      await rename(tmpPath, targetPath)
    } catch {
      await rm(tmpPath, { force: true }).catch(() => undefined)
      // Invalidate any prior turn's file; propagate if removal fails so hooks never read a stale origin.
      await rm(targetPath, { force: true })
    }
  }
  activeTurnOriginBySession.delete(input.sessionId)
  activeTurnOriginBySession.set(input.sessionId, attestation)
  if (activeTurnOriginBySession.size > MAX_RECORDED_SESSION_ORIGINS) {
    const oldest = activeTurnOriginBySession.keys().next().value
    if (oldest !== undefined) {
      activeTurnOriginBySession.delete(oldest)
    }
  }
  return attestation
}

export function getSessionTurnOrigin(sessionId: string): SignedTurnOriginAttestation | null {
  return activeTurnOriginBySession.get(sessionId) ?? null
}

/** Reads the active turn origin, falling back to the verified on-disk file if evicted from memory. */
export async function readSessionTurnOrigin(
  sessionId: string,
  userDataPath = hasAppEnvironment() ? getAppEnvironment().getPath('userData') : undefined
): Promise<SignedTurnOriginAttestation | null> {
  const cached = activeTurnOriginBySession.get(sessionId)
  if (cached) {
    return cached
  }
  if (!userDataPath) {
    return null
  }
  try {
    const parsed = JSON.parse(await readFile(turnOriginFilePath(userDataPath, sessionId), 'utf8'))
    const checked = verifyTurnOriginAttestation(parsed, getHostTurnOriginPublicKey())
    return checked.valid && checked.payload.sessionId === sessionId ? parsed : null
  } catch {
    return null
  }
}

export function clearSessionTurnOrigin(sessionId: string, userDataPath?: string): void {
  activeTurnOriginBySession.delete(sessionId)
  if (userDataPath) {
    void rm(turnOriginFilePath(userDataPath, sessionId), { force: true }).catch(() => undefined)
  }
}

/** Convenience wrapper used during handover that resolves the app userData path when present. */
export function recordHandoverTurnOrigin(
  sessionId: string,
  clientMessageId: string,
  body: AgentJournalMessageItem,
  submission?: Pick<AgentJournalSubmission, 'source' | 'origin' | 'queuedMessageId'>
): Promise<SignedTurnOriginAttestation> {
  return recordSessionTurnOrigin({
    sessionId,
    clientMessageId,
    body,
    submission,
    ...(hasAppEnvironment() ? { userDataPath: getAppEnvironment().getPath('userData') } : {})
  })
}
