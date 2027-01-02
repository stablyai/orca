// The agents other people shared with this Orca account, one entry per share: this device's keys for it,
// the host's offer and the relay resume credential. Kept apart from the paired-server registry, which
// older builds read and would dial as a paired server. It holds each share's keys, so a save keeps
// every field and entry this build can't read, as written.
import { readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { BotTeamShareOffer } from '#shared/bots/sharing/bot-team-share-seal'
import { BotShareIdSchema, type BotShareAnswered } from '#shared/bots/sharing/bot-team-shares'
import { ResumeCredential } from './shared-bot-resume-credential'
import { SharedBotRenewals } from './shared-bot-renewals'
import { writeSecureFileAsync } from '#shared/secure-storage/secure-file-async-write'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '#shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'
import nacl from 'tweetnacl'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { isFileMissing } from '#shared/errors/errno-code'

export const SHARED_BOT_HOSTS_FILENAME = 'shared-bot-hosts.json'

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

/** The host's last status answer, kept so a host away reads as it last said after a restart too. */
const KeptStatus = lazyZodSchema(() =>
  z.looseObject({
    runtimeId: Text,
    runtimeProtocolVersion: z.number().int().optional(),
    minCompatibleRuntimeClientVersion: z.number().int().optional(),
    capabilities: z.array(z.string()).optional(),
    appVersion: z.string().optional()
  })
)
type SharedBotKeptStatus = z.infer<typeof KeptStatus>

// A phone of this computer's that the host gave a key of its own: `removed` once the phone was unpaired
// here, until the host has ended that key.
const SharedBotPhone = lazyZodSchema(() =>
  z.looseObject({
    phoneDeviceId: Text,
    hostDeviceId: Text,
    removed: z.literal(true).optional()
  })
)
type SharedBotPhone = z.infer<typeof SharedBotPhone>

const SharedBotHostEntry = lazyZodSchema(() =>
  z.looseObject({
    shareId: BotShareIdSchema,
    // The Orca account it is kept for, always saved with it; absent from an older build's.
    account: Text.optional(),
    // The paired-server id the app routes this host's calls by; minted once, kept for the share's life.
    environmentId: Text,
    botId: Text,
    botName: Text,
    ownerName: Text,
    botPurpose: Text.optional(),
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
    // Viewer-local sidebar order for this shared agent, kept on this computer instead of the owner's host.
    sidebarOrder: z.number().int().nonnegative().optional(),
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
    // Legacy home workspace ids retained for cleanup after their share entry was removed.
    pendingHomeWorkspaceIds: z.array(z.unknown()).default([])
  })
)
const Declined = lazyZodSchema(() =>
  z.looseObject({ shareId: BotShareIdSchema, declinedAt: z.number().int().nonnegative() })
)

type DeclinedRow = z.infer<typeof Declined>

type ParsedFile = {
  entries: SharedBotHostEntry[]
  declined: Map<string, DeclinedRow>
  pendingHomeWorkspaceIds: string[]
  /** What this build couldn't read, written back as it was: another build's shares and keys. */
  kept: { shares: unknown[]; declined: unknown[]; top: Record<string, unknown> }
}

/** Entry by entry, so one this build can't read is kept as it was, never the whole file. Null when
 *  the file itself isn't one this build can read. */
function parseFile(text: string): ParsedFile | null {
  const file = SharedBotHostsFile.safeParse(JSON.parse(text))
  if (!file.success) {
    return null
  }
  const { v: _v, shares, declined, pendingHomeWorkspaceIds, ...top } = file.data
  const kept: ParsedFile['kept'] = { shares: [], declined: [], top }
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
      declinedAt.set(entry.data.shareId, entry.data)
    } else {
      kept.declined.push(raw)
    }
  }
  return {
    entries,
    declined: declinedAt,
    pendingHomeWorkspaceIds: pendingHomeWorkspaceIds.filter(
      (id): id is string => typeof id === 'string' && id.length > 0
    ),
    kept
  }
}

const NOTHING_KEPT: ParsedFile['kept'] = { shares: [], declined: [], top: {} }

const shareIdOf = (raw: unknown): string | undefined =>
  typeof raw === 'object' && raw !== null && 'shareId' in raw && typeof raw.shareId === 'string'
    ? raw.shareId
    : undefined
const accountOf = (raw: unknown): unknown =>
  typeof raw === 'object' && raw !== null && 'account' in raw ? raw.account : undefined
const homeWorkspaceIdOf = (raw: unknown): string | undefined =>
  typeof raw === 'object' &&
  raw !== null &&
  'homeWorkspaceId' in raw &&
  typeof raw.homeWorkspaceId === 'string' &&
  raw.homeWorkspaceId.length > 0
    ? raw.homeWorkspaceId
    : undefined

/** Read once at start; every change is kept in memory at once and written behind, in order. */
export class SharedBotHostStore {
  private readonly path: string
  private entries: SharedBotHostEntry[] = []
  private declinedAt = new Map<string, DeclinedRow>()
  private pendingHomes = new Set<string>()
  private kept = NOTHING_KEPT
  // False when the last load met a share it could not read, so the kept list is not every share.
  private readWhole = true
  // The file is there but not one this build reads: it is never written over.
  private unreadable = false
  private writes: Promise<void> = Promise.resolve()
  private readonly renewals = new SharedBotRenewals(() => this.write(this.entries))
  private writeSeq = 0
  private unsaved = false
  // Hosts whose share ended this launch: their calls still answer, as no longer shared.
  private readonly removed = new Set<string>()
  private readonly removedListeners = new Set<() => void>()

  constructor(
    userDataPath: string,
    /** Only what is kept for this account now is readable. Absent, everything kept is. */
    private readonly reader?: () => string | null,
    private readonly corruptFile: 'preserve' | 'setAside' = 'setAside'
  ) {
    this.path = join(userDataPath, SHARED_BOT_HOSTS_FILENAME)
  }

  async load(): Promise<void> {
    let file: ParsedFile | null = null
    let setAside = false
    try {
      file = parseFile(await readFile(this.path, 'utf8'))
    } catch (error) {
      // No file is no shares.
      if (isFileMissing(error)) {
        this.entries = []
        this.declinedAt = new Map()
        this.pendingHomes = new Set()
        this.kept = NOTHING_KEPT
        this.unreadable = false
        this.readWhole = true
        return
      }
      // Not JSON: set aside for recovery by hand, so a fresh file can take new shares.
      if (this.corruptFile === 'setAside' && error instanceof SyntaxError) {
        try {
          await rename(this.path, `${this.path}.corrupt-${Date.now()}`)
          setAside = true
        } catch (moveError) {
          console.warn(
            '[shared-agents] could not set aside an unreadable shared agents file',
            moveError
          )
        }
      }
    }
    this.entries = file?.entries ?? []
    this.declinedAt = file?.declined ?? new Map()
    this.pendingHomes = new Set(file?.pendingHomeWorkspaceIds ?? [])
    this.kept = file?.kept ?? NOTHING_KEPT
    this.unreadable = file === null && !setAside
    this.readWhole = file !== null && file.kept.shares.length === 0
    if (!this.readWhole) {
      console.warn(
        '[shared-agents] some shared agents could not be read; they are kept as they were'
      )
    }
  }

  /** Whether the last load read every kept share, so one missing from `list` is not kept. */
  readEveryShare(): boolean {
    return this.readWhole
  }

  /** Whether `entry` belongs to the signed-in reader now. */
  private canRead(entry: SharedBotHostEntry): boolean {
    if (!this.reader) {
      return true
    }
    const account = this.reader()
    return account !== null && entry.account === account
  }

  /** The readable entry for `environmentId`, checking the account only when a matching entry exists. */
  readableEntry(environmentId: string): SharedBotHostEntry | undefined {
    const entry = this.entries.find((other) => other.environmentId === environmentId)
    return entry && this.canRead(entry) ? entry : undefined
  }

  /** The kept shares anyone here may use. One without an account is nobody's until the cloud lists it. */
  readable(among: readonly SharedBotHostEntry[] = this.entries): readonly SharedBotHostEntry[] {
    if (!this.reader || among.length === 0) {
      return among
    }
    const account = this.reader()
    return account === null ? [] : among.filter((entry) => entry.account === account)
  }

  /** Share ids kept for an account other than `account`; every one for null. */
  keptForOthers(account: string | null): Set<string> {
    const others = [...this.entries, ...this.kept.shares].filter((raw) => {
      const saved = accountOf(raw)
      return account === null || (saved !== undefined && saved !== account)
    })
    return new Set(others.flatMap((raw) => shareIdOf(raw) ?? []))
  }

  list(): readonly SharedBotHostEntry[] {
    return this.entries
  }

  get(shareId: string): SharedBotHostEntry | undefined {
    return this.entries.find((entry) => entry.shareId === shareId)
  }

  /** Whether the file keeps an entry for `shareId` this build can't read: another build's, with its
   *  keys. This build neither offers, accepts nor keeps a second entry for it. */
  hasUnread(shareId: string): boolean {
    // A whole file this build can't read may hold any share.
    return this.unreadable || this.kept.shares.some((raw) => shareIdOf(raw) === shareId)
  }

  /** Share ids of the entries this build can't read. */
  unreadShareIds(): string[] {
    return this.kept.shares.flatMap((raw) => shareIdOf(raw) ?? [])
  }

  put(entry: SharedBotHostEntry): void {
    this.update({ put: [entry] })
  }

  /** Keeps the host's status answer with its share; written only when it changed. */
  keepStatus(environmentId: string, status: SharedBotKeptStatus): void {
    const entry = this.entries.find((other) => other.environmentId === environmentId)
    const kept = KeptStatus.safeParse(status).data
    if (entry && kept && JSON.stringify(entry.status) !== JSON.stringify(kept)) {
      this.put({ ...entry, status: kept })
    }
  }

  remove(shareIds: ReadonlySet<string>): void {
    this.update({ remove: shareIds })
  }

  /** Applies removals and puts in a single store write, or none when nothing changed. */
  update(changes: {
    remove?: ReadonlySet<string>
    put?: readonly SharedBotHostEntry[]
    order?: readonly string[]
  }): void {
    const byId = new Map(this.entries.map((entry) => [entry.shareId, entry]))
    const take = (id: string) => {
      const entry = byId.get(id)
      return entry && byId.delete(id) ? [entry] : []
    }
    const removed = [...(changes.remove ?? [])].flatMap(take)
    removed.forEach((entry) => {
      this.removed.add(entry.environmentId)
      if (entry.homeWorkspaceId) {
        this.pendingHomes.add(entry.homeWorkspaceId)
      }
    })
    // An ended share's unread entry goes with it: its keys open nothing any more.
    const isRemoved = (id?: string) => id !== undefined && Boolean(changes.remove?.has(id))
    const unread: unknown[] = []
    for (const raw of this.kept.shares) {
      if (isRemoved(shareIdOf(raw))) {
        const homeId = homeWorkspaceIdOf(raw)
        if (homeId) {
          this.pendingHomes.add(homeId)
        }
      } else {
        unread.push(raw)
      }
    }
    const anyRemoved = removed.length > 0 || unread.length !== this.kept.shares.length
    this.kept = anyRemoved ? { ...this.kept, shares: unread } : this.kept
    const puts = (changes.put ?? []).filter((entry) => !this.hasUnread(entry.shareId))
    if (puts.length !== (changes.put?.length ?? 0)) {
      console.warn('[shared-agents] not keeping a second entry for a share this Orca cannot read')
    }
    puts.forEach((entry) => {
      this.removed.delete(entry.environmentId)
      byId.set(entry.shareId, entry)
    })
    const ordered = (changes.order ?? []).flatMap(take)
    const next = [...byId.values(), ...ordered]
    const reordered = next.some((entry, i) => entry.shareId !== this.entries[i]?.shareId)
    if (anyRemoved || puts.length > 0 || reordered || this.unsaved) {
      this.write(next)
      if (anyRemoved) {
        this.removedListeners.forEach((listener) => listener())
      }
    }
  }

  /** Called once kept shares were removed (ended or revoked), after `list` stopped naming them. */
  onRemoved(listener: () => void): () => void {
    this.removedListeners.add(listener)
    return () => this.removedListeners.delete(listener)
  }

  /** Keeps that this account declined the share at `at`, so it is never offered again. */
  decline(shareId: string, at: number): void {
    if (!this.hasUnread(shareId) && !this.declinedAt.has(shareId)) {
      this.declinedAt.set(shareId, { shareId, declinedAt: at })
      this.write(this.entries)
    }
  }

  /** This account's answer to the share, for `botShareUsable`. */
  answer(shareId: string): BotShareAnswered {
    const declinedAt = this.declinedAt.get(shareId)?.declinedAt
    return declinedAt === undefined ? {} : { declinedAt }
  }

  /** Whether `environmentId` named a share this launch removed. */
  wasRemoved(environmentId: string): boolean {
    return this.removed.has(environmentId)
  }

  noteRenewed(shareId: string, renewedAt: number): void {
    this.entries = this.renewals.record(this.entries, shareId, renewedAt)
  }

  /** Legacy home workspace ids retained for cleanup after their share entry was removed. */
  pendingHomeWorkspaceIds(): readonly string[] {
    return [...this.pendingHomes]
  }

  /** Drops legacy home workspace ids in one store write once cleanup removed them (or confirmed them gone). */
  clearPendingHomeWorkspaceIds(workspaceIds: Iterable<string>): void {
    let changed = false
    for (const workspaceId of workspaceIds) {
      if (this.pendingHomes.delete(workspaceId)) {
        changed = true
      }
    }
    if (changed) {
      this.write(this.entries)
    }
  }

  /** Every write so far is on disk. */
  flushed(): Promise<void> {
    this.renewals.flush()
    return this.writes
  }

  private write(entries: SharedBotHostEntry[]): void {
    // Memory follows only what the file keeps: an unsaved entry would pair with keys nothing keeps.
    if (this.unreadable) {
      console.warn('[shared-agents] not saving shared agents over a file this Orca cannot read')
      return
    }
    this.entries = entries
    const declined = [...this.declinedAt.values(), ...this.kept.declined]
    const payload = {
      ...this.kept.top,
      v: 1,
      shares: [...entries, ...this.kept.shares],
      declined,
      ...(this.pendingHomes.size > 0 ? { pendingHomeWorkspaceIds: [...this.pendingHomes] } : {})
    }
    const contents = JSON.stringify(payload, null, 2)
    this.renewals.includedInWrite()
    const seq = ++this.writeSeq
    this.unsaved = false
    const onError = (error: unknown) => {
      this.unsaved = this.unsaved || seq === this.writeSeq
      console.warn('[shared-agents] could not save shared agents', error)
    }
    this.writes = this.writes
      .then(() => writeSecureFileAsync(this.path, contents))
      .then(() => undefined, onError)
  }
}
