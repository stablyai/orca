// Host-derived, cryptographically verifiable turn origin metadata for agents and hooks (#46357).
// Never derived from prompt text or display-only silent notices; always stamped by the Orca host.

export const ORCA_MESSAGE_ORIGINS = ['human', 'bot', 'automation', 'webhook', 'connector'] as const

export type OrcaMessageOrigin = (typeof ORCA_MESSAGE_ORIGINS)[number]

export const ORCA_MESSAGE_ORIGIN_ENV = 'ORCA_MESSAGE_ORIGIN'
export const ORCA_MESSAGE_ORIGIN_FILE_ENV = 'ORCA_MESSAGE_ORIGIN_FILE'
export const ORCA_MESSAGE_ORIGIN_PUBLIC_KEY_ENV = 'ORCA_MESSAGE_ORIGIN_PUBLIC_KEY'
export const ORCA_MESSAGE_SENDER_ID_ENV = 'ORCA_MESSAGE_SENDER_ID'
export const ORCA_MESSAGE_SENDER_NAME_ENV = 'ORCA_MESSAGE_SENDER_NAME'

export type OrcaMessageOriginSenderKind =
  | 'owner'
  | 'teammate'
  | 'paired-device'
  | 'bot'
  | 'automation'
  | 'webhook'
  | 'connector'
  | 'orca'

export type OrcaMessageOriginSender = {
  kind: OrcaMessageOriginSenderKind
  /** True only when the host verified identity from its own transport (e.g. local desktop host window). */
  verified: boolean
  accountId?: string
  name?: string
  botId?: string
  automationId?: string
  source?: string
  deviceId?: string
}

export type TurnOriginPayload = {
  version: 1
  sessionId: string
  clientMessageId: string
  origin: OrcaMessageOrigin
  sender: OrcaMessageOriginSender
  issuedAt: number
}

export type SignedTurnOriginAttestation = {
  payload: TurnOriginPayload
  /** Ed25519 signature (base64) over `canonicalTurnOriginMessage(payload)`. */
  signature: string
  /** Algorithm identifier for forward-compatible verifiers. */
  algorithm: 'ed25519'
  /** Host's public verification key (SPKI DER base64) — never a secret token. */
  publicKey: string
}

/** Deterministic canonical byte representation signed by Ed25519. */
export function canonicalTurnOriginMessage(payload: TurnOriginPayload): string {
  const sender = {
    kind: payload.sender.kind,
    verified: payload.sender.verified,
    ...(payload.sender.accountId !== undefined ? { accountId: payload.sender.accountId } : {}),
    ...(payload.sender.name !== undefined ? { name: payload.sender.name } : {}),
    ...(payload.sender.botId !== undefined ? { botId: payload.sender.botId } : {}),
    ...(payload.sender.automationId !== undefined
      ? { automationId: payload.sender.automationId }
      : {}),
    ...(payload.sender.source !== undefined ? { source: payload.sender.source } : {}),
    ...(payload.sender.deviceId !== undefined ? { deviceId: payload.sender.deviceId } : {})
  }
  return JSON.stringify({
    version: payload.version,
    sessionId: payload.sessionId,
    clientMessageId: payload.clientMessageId,
    origin: payload.origin,
    sender,
    issuedAt: payload.issuedAt
  })
}

export function isOrcaMessageOrigin(value: unknown): value is OrcaMessageOrigin {
  return ORCA_MESSAGE_ORIGINS.some((origin) => origin === value)
}
