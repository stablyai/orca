import { resolveClaudeDefaultHome, type ClaudeProfileDescriptor } from '../claude-profile-paths'
import type { ClaudeProfileReport } from '../claude-profile-report'
import type {
  ClaudeProfileSettingsSessionData,
  ClaudeProfileSettingsSessionOutput
} from '../setup/claude-profile-settings-session'
import type { ClaudeProfileSettingsSessionHandle } from '../setup/claude-profile-setup-worker'
import { serializeClaudeAccountSettingsWrites } from './claude-account-settings-writes'
import { ClaudeSettingsSourceWatch } from './claude-settings-source-watch'

// A session that reports nothing for this long is stopped; its writer turn ends only at exit.
const STALL_MS = 60_000

/** null: not synced, because the account is being removed, Orca is quitting, or the worker died. */
export type ClaudeProfileSettingsResult = ClaudeProfileReport | null

type Waiter = {
  /** The first request that can answer it: one sent after the caller asked. */
  seq: number
  resolve: (result: ClaudeProfileSettingsResult) => void
}

type Session = {
  handle: ClaudeProfileSettingsSessionHandle
  closing: boolean
  /** The last request sent to this session; 0 before the first. */
  lastSent: number
  /** Removals waiting for the worker to confirm it stopped touching an account. */
  drops: Map<string, (() => void)[]>
  stall?: ReturnType<typeof setTimeout>
}

export type ClaudeProfileSettingsPropagationDeps = {
  /** Resolves once the System default home is known. */
  ready: Promise<unknown>
  dataRoot: string
  userHome: () => string
  userConfigDir: () => string | undefined
  /** Host accounts in settings; folders setup has not prepared are skipped by the worker. */
  accountIds: () => string[]
  describe: (accountId: string) => ClaudeProfileDescriptor
  hooksEnabled: () => boolean
  claudeVersion: () => Promise<string | undefined>
  openSession: (
    data: ClaudeProfileSettingsSessionData
  ) => Promise<ClaudeProfileSettingsSessionHandle>
  stallMs?: number
}

/**
 * Keeps every prepared account folder's settings.json in step with the System default's: at
 * startup, after each save, and before each launch. One worker session at a time holds the turn
 * among Orca's writers of those files, takes requests while it runs, and reports each account as
 * it finishes, so a launch waits only for its own account. A result answers a caller only when the
 * worker read the System default after the caller asked, so nothing is ever reported current from
 * an earlier read, and nothing is cached between requests.
 */
export class ClaudeProfileSettingsPropagation {
  private readonly waiters = new Map<string, Waiter[]>()
  private readonly outgoing = new Map<
    string,
    { profile: ClaudeProfileDescriptor; priority: boolean }
  >()
  private flushScheduled = false
  private nextSeq = 1
  private session: Session | null = null
  private running: Promise<void> | null = null
  /** Only while a removal runs; emptied when it ends. */
  private readonly removing = new Set<string>()
  private disposed = false
  private started = false
  private readonly watch: ClaudeSettingsSourceWatch

  constructor(private readonly deps: ClaudeProfileSettingsPropagationDeps) {
    this.watch = new ClaudeSettingsSourceWatch(
      () => resolveClaudeDefaultHome(deps.userHome(), deps.userConfigDir()),
      () => this.syncAll()
    )
  }

  /** Watch the System default's settings.json and sync every account once now. */
  start(): void {
    if (this.started) {
      return
    }
    this.started = true
    void this.deps.ready
      .then(async () => {
        await this.watch.bind()
        await this.syncAll()
      })
      .catch((error: unknown) => {
        console.warn('[claude-profile] Account settings sync could not start:', error)
      })
  }

  /** Every host account, selected or not, so idle accounts and System default stay current. */
  async syncAll(): Promise<void> {
    if (this.disposed) {
      return
    }
    const profiles: ClaudeProfileDescriptor[] = []
    for (const id of this.deps.accountIds()) {
      if (!this.removing.has(id)) {
        try {
          profiles.push(this.deps.describe(id))
        } catch (error) {
          console.warn('[claude-profile] Skipping an invalid Claude account:', error)
        }
      }
    }
    // No accounts: no worker, no command lookup.
    if (profiles.length > 0) {
      await Promise.all(profiles.map((profile) => this.request(profile, false)))
    }
  }

  /** Settings for one account, read after this call; `priority` puts it ahead of a full pass. */
  sync(profile: ClaudeProfileDescriptor, priority = true): Promise<ClaudeProfileSettingsResult> {
    if (this.started) {
      this.watch.ensure()
    }
    return this.request(profile, priority)
  }

  /**
   * Stops all work on the account until `endRemoval`, and resolves once the worker can no longer
   * write to its folder, so the folder can be deleted.
   */
  beginRemoval(accountId: string): Promise<void> {
    this.removing.add(accountId)
    this.outgoing.delete(accountId)
    this.settleWaiters(accountId, () => true, null)
    const session = this.session
    if (!session || session.closing) {
      // A closing session has drained; one still waiting for its turn sends only `outgoing`.
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => {
      const drops = session.drops.get(accountId) ?? []
      drops.push(resolve)
      session.drops.set(accountId, drops)
      void session.handle.exited.then(resolve)
      session.handle.post({ type: 'drop', accountId })
    })
  }

  endRemoval(accountId: string): void {
    this.removing.delete(accountId)
  }

  /** Runs `remove` once setup and settings writes for the account have stopped. */
  async whileRemoving(
    accountId: string,
    setup: Promise<unknown> | undefined,
    remove: () => Promise<void>
  ): Promise<void> {
    const stopped = this.beginRemoval(accountId)
    try {
      await setup?.catch(() => {})
      await stopped
      await remove()
    } finally {
      this.endRemoval(accountId)
    }
  }

  /** At quit: no new work, watchers closed, and the worker stops after its current account. */
  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.watch.dispose()
    this.outgoing.clear()
    for (const accountId of this.waiters.keys()) {
      this.settleWaiters(accountId, () => true, null)
    }
    this.close(this.session)
  }

  private request(
    profile: ClaudeProfileDescriptor,
    priority: boolean
  ): Promise<ClaudeProfileSettingsResult> {
    const id = profile.accountId
    if (this.disposed || this.removing.has(id)) {
      return Promise.resolve(null)
    }
    const queued = this.outgoing.get(id)
    this.outgoing.set(id, { profile, priority: priority || queued?.priority === true })
    const { promise, resolve } = Promise.withResolvers<ClaudeProfileSettingsResult>()
    const list = this.waiters.get(id) ?? []
    list.push({ seq: this.nextSeq, resolve })
    this.waiters.set(id, list)
    if (!this.flushScheduled) {
      this.flushScheduled = true
      // Requests made in the same turn share one message.
      queueMicrotask(() => {
        this.flushScheduled = false
        this.flush()
      })
    }
    return promise
  }

  private flush(): void {
    if (this.disposed || this.outgoing.size === 0) {
      return
    }
    const session = this.session
    if (!session || session.closing) {
      this.ensureSession()
      return
    }
    const entries = [...this.outgoing.values()]
    this.outgoing.clear()
    for (const priority of [true, false]) {
      const profiles = entries
        .filter((entry) => entry.priority === priority)
        .map((entry) => entry.profile)
      if (profiles.length > 0) {
        session.lastSent = this.nextSeq++
        session.handle.post({ type: 'sync', seq: session.lastSent, profiles, priority })
      }
    }
    this.armStall(session)
  }

  private ensureSession(): void {
    if (this.running || this.disposed) {
      return
    }
    this.running = this.runSession()
      .catch((error: unknown) => {
        console.warn('[claude-profile] Account settings sync failed:', error)
      })
      .finally(() => {
        this.running = null
        this.session = null
        // Requests the ended session received and never answered.
        const sent = this.nextSeq
        for (const accountId of this.waiters.keys()) {
          this.settleWaiters(accountId, (waiter) => waiter.seq < sent, null)
        }
        if (this.outgoing.size > 0) {
          this.ensureSession()
        }
      })
  }

  private async runSession(): Promise<void> {
    await this.deps.ready
    const hooks = this.deps.hooksEnabled()
    const data: ClaudeProfileSettingsSessionData = {
      dataRoot: this.deps.dataRoot,
      userHome: this.deps.userHome(),
      userConfigDir: this.deps.userConfigDir(),
      hooks,
      claudeVersion: hooks ? await this.deps.claudeVersion().catch(() => undefined) : undefined
    }
    await serializeClaudeAccountSettingsWrites(async () => {
      if (this.disposed || this.outgoing.size === 0) {
        return
      }
      const session: Session = {
        handle: await this.deps.openSession(data),
        closing: false,
        lastSent: 0,
        drops: new Map()
      }
      this.session = session
      session.handle.onMessage((message) => this.receive(session, message))
      if (this.disposed) {
        this.close(session)
      }
      this.flush()
      // The turn ends only when the worker has exited, even after a stall.
      await session.handle.exited
      clearTimeout(session.stall)
    })
  }

  private receive(session: Session, message: ClaudeProfileSettingsSessionOutput): void {
    if (message.type === 'account') {
      this.armStall(session)
      const { report, seq } = message
      this.settleWaiters(message.accountId, (waiter) => waiter.seq <= seq, report)
      return
    }
    if (message.type === 'dropped') {
      for (const resolve of session.drops.get(message.accountId) ?? []) {
        resolve()
      }
      session.drops.delete(message.accountId)
      return
    }
    // Waiting for requests is not a stall.
    clearTimeout(session.stall)
    if (message.seq === session.lastSent && this.outgoing.size === 0) {
      this.close(session)
    }
  }

  private close(session: Session | null): void {
    if (session && !session.closing) {
      session.closing = true
      session.handle.post({ type: 'close' })
    }
  }

  private armStall(session: Session): void {
    clearTimeout(session.stall)
    session.stall = setTimeout(() => {
      console.warn('[claude-profile] Account settings sync stalled; stopping its worker')
      session.handle.terminate()
    }, this.deps.stallMs ?? STALL_MS)
    session.stall.unref?.()
  }

  private settleWaiters(
    accountId: string,
    answers: (waiter: Waiter) => boolean,
    result: ClaudeProfileSettingsResult
  ): void {
    const list = this.waiters.get(accountId)
    if (!list) {
      return
    }
    const rest = list.filter((waiter) => !answers(waiter))
    for (const waiter of list) {
      if (answers(waiter)) {
        waiter.resolve(result)
      }
    }
    if (rest.length > 0) {
      this.waiters.set(accountId, rest)
    } else {
      this.waiters.delete(accountId)
    }
  }
}
