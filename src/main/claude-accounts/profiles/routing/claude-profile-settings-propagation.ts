import { resolveClaudeDefaultHome, type ClaudeProfileDescriptor } from '../claude-profile-paths'
import type {
  ClaudeProfileSettingsSessionData,
  ClaudeProfileSettingsSessionOutput
} from '../setup/claude-profile-settings-session'
import type { ClaudeProfileSettingsSessionHandle } from '../setup/claude-profile-setup-worker'
import {
  ClaudeProfileSetupTurns,
  serializeClaudeAccountSettingsWrites
} from './claude-account-settings-writes'
import { ClaudeSettingsAccountOrder } from './claude-profile-settings-account-order'
import {
  ClaudeProfileSettingsWriterSession,
  type DirtyClaudeSettingsAccount
} from './claude-profile-settings-session-state'
import { ClaudeSettingsSourceWatch } from './claude-settings-source-watch'
import {
  ClaudeProfileSettingsPassJoin,
  ClaudeProfileSettingsWaiters,
  type ClaudeProfileSettingsResult
} from './claude-profile-settings-waiters'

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
 * One session drains dirty accounts. Main sends one account per writer turn so a launch or a
 * theme edit can run between writes without restarting the worker or resending its queue.
 */
export class ClaudeProfileSettingsPropagation {
  private readonly waiters = new ClaudeProfileSettingsWaiters()
  // Dirty entries survive an unsuccessful write. Only queued entries can run.
  private readonly dirty = new Map<string, DirtyClaudeSettingsAccount>()
  private background = new ClaudeSettingsAccountOrder()
  private readonly launches = new ClaudeSettingsAccountOrder()
  private readonly setupTurns = new ClaudeProfileSetupTurns()
  private sourceVersion = 0
  private flushScheduled = false
  private nextSeq = 1
  private session: ClaudeProfileSettingsWriterSession | null = null
  private running: Promise<void> | null = null
  /** Only while a removal runs; emptied when it ends. */
  private readonly removing = new Set<string>()
  private disposed = false
  private started = false
  private readonly passJoin = new ClaudeProfileSettingsPassJoin()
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
        if (!(await this.syncAll())) {
          this.watch.forgetSynced()
        }
      })
      .catch((error: unknown) => {
        console.warn('[claude-profile] Account settings sync could not start:', error)
      })
  }

  /**
   * Every host account, selected or not, so idle accounts and System default stay current.
   * Resolves false when an account was not synced.
   */
  syncAll(): Promise<boolean> {
    if (this.disposed) {
      return Promise.resolve(false)
    }
    const requested: string[] = []
    const sourceVersion = ++this.sourceVersion
    for (const id of this.deps.accountIds()) {
      if (!this.removing.has(id)) {
        try {
          this.dirty.set(id, { profile: this.deps.describe(id), sourceVersion })
          // A queued launch also answers the pass for its account.
          if (!this.launches.has(id)) {
            this.background.add(id)
          }
          requested.push(id)
        } catch (error) {
          console.warn('[claude-profile] Skipping an invalid Claude account:', error)
        }
      }
    }
    this.scheduleFlush()
    return this.passJoin.join(requested, this.nextSeq, sourceVersion)
  }
  /** Settings for one account, read after this call. */
  sync(profile: ClaudeProfileDescriptor): Promise<ClaudeProfileSettingsResult> {
    if (this.started && !this.disposed) {
      this.watch.ensure()
    }
    return this.requestLaunch(profile)
  }

  /**
   * Stops all work on the account until `endRemoval`, and resolves once the worker can no longer
   * write to its folder, so the folder can be deleted.
   */
  beginRemoval(accountId: string): Promise<void> {
    this.removing.add(accountId)
    this.background.delete(accountId)
    this.launches.delete(accountId)
    this.dirty.delete(accountId)
    this.waiters.settle(accountId, Infinity, null)
    this.passJoin.settle(accountId, Infinity, null)
    this.setupTurns.withdraw(accountId)
    const active = this.session?.active
    return active?.entry.profile.accountId === accountId ? active.done.promise : Promise.resolve()
  }

  /**
   * A setup worker's settings step: 'go' once it holds the writer turn (held until `finished`),
   * or the account goes to the live session instead. A first setup always takes the turn: the
   * session leaves a folder without its marker alone.
   */
  async setupTurn(
    profile: ClaudeProfileDescriptor,
    firstSetup: boolean,
    finished: Promise<void>
  ): Promise<{ kind: 'go' } | { kind: 'skip'; result: Promise<ClaudeProfileSettingsResult> }> {
    const id = profile.accountId
    if (this.disposed || this.removing.has(id)) {
      return { kind: 'skip', result: Promise.resolve(null) }
    }
    // A session running or about to open takes the account ahead of its pass.
    if (!firstSetup && this.running && !this.session?.closing) {
      return { kind: 'skip', result: this.requestLaunch(profile) }
    }
    const held = await this.setupTurns.hold(id, finished)
    return held && !this.disposed && !this.removing.has(id)
      ? { kind: 'go' }
      : { kind: 'skip', result: Promise.resolve(null) }
  }

  endRemoval(accountId: string): void {
    this.removing.delete(accountId)
  }

  /** At quit: no new work, watchers closed, and the worker stops after its current account. */
  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.watch.dispose()
    this.suspendOutgoing()
    this.dirty.clear()
    this.setupTurns.dispose()
    this.session?.close()
  }

  private requestLaunch(profile: ClaudeProfileDescriptor): Promise<ClaudeProfileSettingsResult> {
    const id = profile.accountId
    if (this.disposed || this.removing.has(id)) {
      return Promise.resolve(null)
    }
    this.dirty.set(id, { profile, sourceVersion: ++this.sourceVersion })
    this.background.delete(id)
    this.launches.add(id)
    this.scheduleFlush()
    return this.waiters.add(id, this.nextSeq)
  }

  private scheduleFlush(): void {
    if (!this.flushScheduled) {
      this.flushScheduled = true
      queueMicrotask(() => {
        this.flushScheduled = false
        this.flush()
      })
    }
  }

  private flush(): void {
    if (this.disposed) {
      return
    }
    const session = this.session
    if (!session) {
      if (!this.running && this.hasWork()) {
        this.running = this.runSession()
          .catch((error: unknown) => {
            this.suspendOutgoing()
            console.warn('[claude-profile] Account settings sync failed:', error)
          })
          .finally(() => {
            this.running = null
            this.flush()
          })
      }
      return
    }
    if (session.closing || session.writing) {
      return
    }
    if (!this.hasWork()) {
      session.close()
      return
    }
    session.writing = true
    void serializeClaudeAccountSettingsWrites(() => this.writeNext(session), session.abort.signal)
      .catch((error: unknown) => {
        if (!session.abort.signal.aborted) {
          session.terminate()
          console.warn('[claude-profile] Account settings write failed:', error)
        }
      })
      .finally(() => {
        session.writing = false
        this.flush()
      })
  }

  private async writeNext(session: ClaudeProfileSettingsWriterSession): Promise<void> {
    const backgroundId = this.background.first
    const launchId = session.chooseLaunch(this.launches.first, backgroundId)
    const accountId = launchId ?? backgroundId
    const entry = accountId === undefined ? undefined : this.dirty.get(accountId)
    if (!entry) {
      return
    }
    this.launches.delete(entry.profile.accountId)
    this.background.delete(entry.profile.accountId)
    await session.write(entry, this.nextSeq++, launchId !== undefined)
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
    if (this.disposed || !this.hasWork()) {
      return
    }
    const session = new ClaudeProfileSettingsWriterSession(
      await this.deps.openSession(data),
      this.deps.stallMs
    )
    this.session = session
    session.handle.onMessage((message) => this.receive(session, message))
    if (this.disposed) {
      session.close()
    }
    this.flush()
    try {
      await session.handle.exited
    } finally {
      session.exited()
      this.session = null
      if (!session.closing || session.active) {
        this.suspendOutgoing()
      }
      this.finishWrite(session, null)
    }
  }

  private receive(
    session: ClaudeProfileSettingsWriterSession,
    message: ClaudeProfileSettingsSessionOutput
  ): void {
    const active = session.active
    if (!active || message.seq !== active.seq) {
      return
    }
    if (message.type === 'account' && message.accountId !== active.entry.profile.accountId) {
      return
    }
    const report = message.type === 'account' ? message.report : null
    // Keep the newer save and independent launch requests eligible for a fresh read.
    if (
      report?.surfaces['settings.json'] === 'unknown' &&
      this.passJoin.suspend(active.entry.sourceVersion)
    ) {
      this.background = new ClaudeSettingsAccountOrder()
    }
    this.finishWrite(session, report)
  }

  private finishWrite(
    session: ClaudeProfileSettingsWriterSession,
    report: ClaudeProfileSettingsResult
  ): void {
    const active = session.active
    if (!active) {
      return
    }
    const id = active.entry.profile.accountId
    if (
      report &&
      report.warnings.length === 0 &&
      report.surfaces['settings.json'] !== 'unknown' &&
      this.dirty.get(id) === active.entry
    ) {
      this.dirty.delete(id)
    }
    this.waiters.settle(id, active.seq, report)
    this.passJoin.settle(id, active.seq, report)
    session.finishWrite()
  }

  private suspendOutgoing(): void {
    this.background = new ClaudeSettingsAccountOrder()
    this.launches.clear()
    this.passJoin.suspend()
    this.waiters.settleAll(Infinity, null)
  }

  private hasWork(): boolean {
    return this.background.first !== undefined || this.launches.first !== undefined
  }
}
