// File schema, entry builders, and legacy-row migration for `shared-bot-hosts.json`.
// Preserves unknown fields and unreadable entries so a newer Orca build's keys are never lost.
import { z } from 'zod'
import nacl from 'tweetnacl'
import { BotTeamShareOffer } from '../../../shared/bots/bot-team-share-seal'
import { BotShareIdSchema } from '../../../shared/bots/bot-team-shares'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '../../../shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'

const Text = lazyZodSchema(() => z.string().min(1))
const KeyPair = lazyZodSchema(() => z.looseObject({ publicKeyB64: Text, secretKeyB64: Text }))

export const SharedBotHeldMessage = lazyZodSchema(() =>
  z.looseObject({
    clientMessageId: Text,
    chat: z.union([z.looseObject({ sessionId: Text }), z.looseObject({ newChatId: Text })]),
    // A new chat's session once the host started it: the chat the message lands in.
    startedAs: Text.optional(),
    // Kept on this device only, to draw it in its chat and send it again if the host refuses it.
    // Absent in a store written before held messages kept their words.
    text: z.string().default(''),
    // Sealed with it, and kept to send it again.
    attachments: z.array(z.looseObject({ name: Text, contentBase64: z.string() })).optional(),
    sentAt: z.number().int().nonnegative()
  })
)
export type SharedBotHeldMessage = z.infer<typeof SharedBotHeldMessage>

const ResumeCredential = lazyZodSchema(() =>
  z.looseObject({
    token: Text,
    hash: Text,
    version: z.number().int().positive(),
    // Where the host's relay is now: it can move cells after the invite.
    relay: z.looseObject({ cellUrl: Text, relayHostId: Text })
  })
)

/** The host's last status answer, kept so a host away reads as it last said after a restart too. */
export const KeptStatus = lazyZodSchema(() =>
  z.looseObject({
    runtimeId: Text,
    runtimeProtocolVersion: z.number().int().optional(),
    minCompatibleRuntimeClientVersion: z.number().int().optional(),
    capabilities: z.array(z.string()).optional(),
    appVersion: z.string().optional()
  })
)
export type SharedBotKeptStatus = z.infer<typeof KeptStatus>

// A phone of this computer's that the host gave a key of its own: `removed` once the phone was unpaired
// here, until the host has ended that key.
const SharedBotPhone = lazyZodSchema(() =>
  z.looseObject({
    phoneDeviceId: Text,
    hostDeviceId: Text,
    removed: z.literal(true).optional()
  })
)
export type SharedBotPhone = z.infer<typeof SharedBotPhone>

const SharedBotHostEntry = lazyZodSchema(() =>
  z.looseObject({
    shareId: BotShareIdSchema,
    // The signed-in Orca account that owns this share; absent in older files until claimed.
    accountId: Text.optional(),
    // The paired-server id the app routes this host's calls by; minted once, kept for the share's life.
    environmentId: Text,
    botId: Text,
    botName: Text,
    ownerName: Text,
    // The host's E2EE key held messages are sealed to; absent, nothing is held for it.
    hostKey: Text.optional(),
    // Ed25519: signs the relay auth and held messages. Curve25519: the host seals its offer to it.
    deviceKey: KeyPair,
    sealKey: KeyPair,
    // The host's latest answer: its key and this device's id there, and a relay invite while unexpired.
    offer: lazyZodSchema(() =>
      BotTeamShareOffer.loose().extend({ relay: BotTeamShareOffer.shape.relay.loose() })
    ).optional(),
    // The offer's invite the relay refused (spent or expired early): never dialed again.
    refusedInvite: Text.optional(),
    // Minted and persisted before install, so a lost reply retries the same request.
    pendingResume: z.looseObject({ token: Text, hash: Text, reqId: Text }).optional(),
    resume: ResumeCredential.optional(),
    acceptedAt: z.number().int().nonnegative().optional(),
    // When Accept on this computer put its row in the sidebar: it sorts there as a bot made then.
    // Absent on a share accepted before, or on another device, which keeps its old order.
    placedAt: z.number().int().nonnegative().optional(),
    // The home an older build kept on this computer; removed at startup (shared-bot-home-cleanup.ts).
    homeWorkspaceId: Text.optional(),
    status: KeptStatus.optional(),
    held: z.array(SharedBotHeldMessage),
    // Absent in a store from before phones reached shared agents.
    phones: z.array(SharedBotPhone).default([])
  })
)
export type SharedBotHostEntry = z.infer<typeof SharedBotHostEntry>

/** A share seen for the first time: a stable environment id from its share id, and fresh keys this device keeps for it. */
export function newSharedBotHostEntry(share: {
  shareId: string
  botId: string
  botName: string
  ownerName: string
}): SharedBotHostEntry {
  const device = nacl.sign.keyPair()
  const seal = NODE_PAIRED_E2EE_PRIMITIVES.generateKeyPair()
  const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64')
  return {
    shareId: share.shareId,
    environmentId: `shared-bot-${share.shareId}`,
    botId: share.botId,
    botName: share.botName,
    ownerName: share.ownerName,
    deviceKey: { publicKeyB64: b64(device.publicKey), secretKeyB64: b64(device.secretKey) },
    sealKey: { publicKeyB64: b64(seal.publicKey), secretKeyB64: b64(seal.secretKey) },
    held: [],
    phones: []
  }
}

/** The key held messages are sealed to: the host's own, from its offer, once paired; before that,
 *  only the cloud's word for it. */
export function sharedBotHostKey(
  entry: Pick<SharedBotHostEntry, 'offer' | 'hostKey'>
): string | undefined {
  return entry.offer?.hostPublicKeyB64 ?? entry.hostKey
}

const SharedBotHostsFile = lazyZodSchema(() =>
  z.looseObject({
    v: z.literal(1),
    shares: z.array(z.unknown()),
    // Shares this account declined, and when: never offered again. Absent in a file from before.
    declined: z.array(z.unknown()).default([]),
    // Persisted account ownership for legacy unreadable rows, kept apart from the untouched raw row.
    unreadOwners: z.record(z.string(), z.unknown()).optional()
  })
)
const Declined = lazyZodSchema(() =>
  z.looseObject({
    shareId: BotShareIdSchema,
    accountId: Text.optional(),
    declinedAt: z.number().int().nonnegative()
  })
)

export type DeclinedRow = z.infer<typeof Declined>

export function declinedKey(shareId: string, accountId: string | undefined): string {
  return `${accountId ?? ''}\0${shareId}`
}

export type ParsedSharedBotHostsFile = {
  entries: SharedBotHostEntry[]
  declined: Map<string, DeclinedRow>
  unreadOwners: Map<string, string>
  /** What this build couldn't read, written back as it was: another build's shares and keys. */
  kept: { shares: unknown[]; declined: unknown[]; top: Record<string, unknown> }
}

export const NOTHING_KEPT: ParsedSharedBotHostsFile['kept'] = {
  shares: [],
  declined: [],
  top: {}
}

/** Entry by entry, so one this build can't read is kept as it was, never the whole file. Null when
 *  the file itself isn't one this build can read. */
export function parseSharedBotHostsFile(text: string): ParsedSharedBotHostsFile | null {
  const file = SharedBotHostsFile.safeParse(JSON.parse(text))
  if (!file.success) {
    return null
  }
  const { v: _v, shares, declined, unreadOwners: rawUnreadOwners, ...top } = file.data
  const kept: ParsedSharedBotHostsFile['kept'] = { shares: [], declined: [], top }
  const entries = shares.flatMap((raw) => {
    const entry = SharedBotHostEntry.safeParse(raw)
    if (!entry.success) {
      kept.shares.push(raw)
    }
    return entry.data ?? []
  })
  const declinedAt = new Map<string, DeclinedRow>()
  for (const raw of declined) {
    const entry = Declined.safeParse(raw)
    if (entry.success) {
      declinedAt.set(declinedKey(entry.data.shareId, entry.data.accountId), entry.data)
    } else {
      kept.declined.push(raw)
    }
  }
  const ownerlessUnreadIds = new Set(
    kept.shares.flatMap((raw) => {
      const shareId = shareIdOf(raw)
      return typeof shareId === 'string' && accountIdOf(raw) === undefined ? [shareId] : []
    })
  )
  const unreadOwners = new Map<string, string>()
  for (const [shareId, owner] of Object.entries(rawUnreadOwners ?? {})) {
    if (typeof owner === 'string' && owner.length > 0 && ownerlessUnreadIds.has(shareId)) {
      unreadOwners.set(shareId, owner)
    }
  }
  return { entries, declined: declinedAt, unreadOwners, kept }
}

/** Serializes the store state to JSON while preserving unknown top-level/row fields and unread owners. */
export function serializeSharedBotHostsFile(state: {
  entries: readonly SharedBotHostEntry[]
  declinedAt: ReadonlyMap<string, DeclinedRow>
  unreadOwners: ReadonlyMap<string, string>
  kept: ParsedSharedBotHostsFile['kept']
}): string {
  const declined = [...state.declinedAt.values(), ...state.kept.declined]
  return JSON.stringify(
    {
      ...state.kept.top,
      v: 1,
      shares: [...state.entries, ...state.kept.shares],
      declined,
      ...(state.unreadOwners.size > 0
        ? { unreadOwners: Object.fromEntries(state.unreadOwners) }
        : {})
    },
    null,
    2
  )
}

export function shareIdOf(raw: unknown): unknown {
  return typeof raw === 'object' && raw !== null && 'shareId' in raw ? raw.shareId : undefined
}

export function accountIdOf(raw: unknown): string | undefined {
  return typeof raw === 'object' &&
    raw !== null &&
    'accountId' in raw &&
    typeof raw.accountId === 'string' &&
    raw.accountId.length > 0
    ? raw.accountId
    : undefined
}

export function hasUnassignedRows(
  entries: readonly SharedBotHostEntry[],
  declinedAt: ReadonlyMap<string, DeclinedRow>,
  unreadShares: readonly unknown[],
  unreadOwners: ReadonlyMap<string, string>
): boolean {
  return (
    entries.some((entry) => entry.accountId === undefined) ||
    [...declinedAt.values()].some((row) => row.accountId === undefined) ||
    unreadShares.some((raw) => {
      const shareId = shareIdOf(raw)
      return (
        typeof shareId === 'string' && accountIdOf(raw) === undefined && !unreadOwners.has(shareId)
      )
    })
  )
}

export function unreadOwnerOf(
  raw: unknown,
  unreadOwners: ReadonlyMap<string, string>
): string | undefined {
  const explicit = accountIdOf(raw)
  if (explicit !== undefined) {
    return explicit
  }
  const shareId = shareIdOf(raw)
  return typeof shareId === 'string' ? unreadOwners.get(shareId) : undefined
}

export function claimOwnerlessUnreadOwners(
  unreadShares: readonly unknown[],
  unreadOwners: Map<string, string>,
  accountId: string
): boolean {
  let changed = false
  for (const raw of unreadShares) {
    const shareId = shareIdOf(raw)
    if (
      typeof shareId === 'string' &&
      accountIdOf(raw) === undefined &&
      !unreadOwners.has(shareId)
    ) {
      unreadOwners.set(shareId, accountId)
      changed = true
    }
  }
  return changed
}

/** Assigns legacy rows with no `accountId` to `accountId`; returns null when nothing needed migration. */
export function claimUnassignedRows(
  entries: readonly SharedBotHostEntry[],
  declinedAt: ReadonlyMap<string, DeclinedRow>,
  accountId: string
): { entries: SharedBotHostEntry[]; declinedAt: Map<string, DeclinedRow> } | null {
  let changed = false
  const existingShareIds = new Set(
    entries.filter((entry) => entry.accountId === accountId).map((entry) => entry.shareId)
  )
  const nextEntries: SharedBotHostEntry[] = []
  for (const entry of entries) {
    if (entry.accountId !== undefined) {
      nextEntries.push(entry)
      continue
    }
    changed = true
    if (!existingShareIds.has(entry.shareId)) {
      existingShareIds.add(entry.shareId)
      nextEntries.push({ ...entry, accountId })
    }
  }
  const nextDeclined = new Map<string, DeclinedRow>()
  for (const row of declinedAt.values()) {
    if (row.accountId !== undefined) {
      nextDeclined.set(declinedKey(row.shareId, row.accountId), row)
    }
  }
  for (const row of declinedAt.values()) {
    if (row.accountId !== undefined) {
      continue
    }
    changed = true
    const key = declinedKey(row.shareId, accountId)
    if (!nextDeclined.has(key)) {
      nextDeclined.set(key, { ...row, accountId })
    }
  }
  return changed ? { entries: nextEntries, declinedAt: nextDeclined } : null
}
