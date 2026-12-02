import { resolveClaudeDefaultHome, type ClaudeProfileDescriptor } from '../claude-profile-paths'
import type {
  ClaudeProfileSettingsSessionData,
  ClaudeProfileSettingsSessionOutput
} from '../setup/claude-profile-settings-session'
import type { ClaudeProfileSettingsSessionHandle } from '../setup/claude-profile-setup-worker'
import { serializeClaudeAccountSettingsWrites } from './claude-account-settings-writes'
import { ClaudeSettingsSourceWatch } from './claude-settings-source-watch'
import {
  ClaudeProfileSettingsWaiters,
  type ClaudeProfileSettingsResult
} from './claude-profile-settings-waiters'

// A session that reports nothing for this long is stopped; its writer turn ends only at exit.
const STALL_MS = 60_000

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
  private readonly waiters = new ClaudeProfileSettingsWaiters()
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
        await this.watch.noteSynced()
        await this.syncAll()
      })
      .catch((error: unknown) => {
        console.warn('[claude-profile] Account settings sync could not start:', error)
      })
  }

  /**
   * Every host account, selected or not, so idle accounts and System default stay current.
   * Resolves false when an account was not synced.
   */
  async syncAll(): Promise<boolean> {
    if (this.disposed) {
      return false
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
    const results = await Promise.all(profiles.map((profile) => this.request(profile, false)))
    return results.every((result) => result !== null)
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
    this.waiters.settle(accountId, Infinity, null)
    const session = this.session
    if (!session) {
      // A session still waiting for its turn sends only `outgoing`.
      return Promise.resolve()
    }
    if (session.closing) {
      // It may still be finishing an account, at quit or after a stall.
      return session.handle.exited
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
    this.waiters.settleAll(Infinity, null)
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
    // One background waiter per account, moved to the newest request, so saves cannot pile up.
    const promise = priority
      ? this.waiters.add(id, this.nextSeq)
      : this.waiters.addBackground(id, this.nextSeq)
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
    // Only progress extends the deadline; new requests do not.
    if (!session.stall) {
      this.armStall(session)
    }
  }

  private ensureSession(): void {
    if (this.running || this.disposed) {
      return
    }
    let opened = false
    this.running = this.runSession(() => {
      opened = true
    })
      .catch((error: unknown) => {
        console.warn('[claude-profile] Account settings sync failed:', error)
      })
      .finally(() => {
        this.running = null
        this.session = null
        if (!opened) {
          // The worker never started: answer these callers now instead of retrying in a loop.
          for (const accountId of this.outgoing.keys()) {
            this.waiters.settle(accountId, Infinity, null)
          }
          this.outgoing.clear()
        }
        // Requests the ended session received and never answered.
        this.waiters.settleAll(this.nextSeq - 1, null)
        if (this.outgoing.size > 0) {
          this.ensureSession()
        }
      })
  }

  private async runSession(markOpened: () => void): Promise<void> {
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
      markOpened()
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
      this.waiters.settle(message.accountId, message.seq, message.report)
      return
    }
    if (message.type === 'dropped') {
      for (const resolve of session.drops.get(message.accountId) ?? []) {
        resolve()
      }
      session.drops.delete(message.accountId)
      return
    }
    // An earlier drain, such as the one a new worker sends first, says nothing about later requests.
    if (message.seq !== session.lastSent) {
      return
    }
    // Waiting for requests is not a stall.
    clearTimeout(session.stall)
    session.stall = undefined
    if (this.outgoing.size === 0) {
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
      // New requests wait for the next session instead of going to this one.
      session.closing = true
      session.handle.terminate()
    }, this.deps.stallMs ?? STALL_MS)
    session.stall.unref?.()
  }
}
