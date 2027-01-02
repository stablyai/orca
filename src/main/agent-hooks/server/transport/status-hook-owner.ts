import { hookRootAnswerDeadline } from '#shared/agent-hook-listener/presence/hook-root-attempts'
import {
  drainAgentHookSpoolAsync,
  type SpoolRecord
} from '#shared/agent-hook-listener/transport/agent-hook-spool'
import type { AgentPresenceChecks } from '../exits/agent-presence-checks'
import type { SpoolHookReplay } from '../ingest/spool-hook-replay'
import type { LaunchAuthority } from '../panes/launch-authority'
import type { PaneKeyAliases } from '../panes/pane-key-aliases'
import type { RestoredStatus } from '../persistence/restored-status'
import type { StatusPersistence } from '../persistence/status-persistence'
import { ListenerSet } from '../rows/listener-set'
import type { OpenDialogRenewals } from '../rows/open-dialog-renewals'
import type { ClaudeHelperKills } from '../turns/claude-helper-kills'
import type { TerminalModelWaits } from '../turns/terminal-model-waits'
import type { HookServerRun } from './hook-server-run'
import type { HookServerRuntimeEnv } from './hook-server-runtime-env'

/** Restores what an earlier run saved, and replays the hooks it missed, before the first live hook
 *  is taken; loaded once per server, however often its hooks are switched. */
export class StatusHookOwner {
  readonly hydrated = new ListenerSet<void>('hydrated')
  private loaded = false
  private loading: Promise<void> | null = null
  private restoredOwnersChecked: Promise<void> = Promise.resolve()
  /** Opens what a `holdIngress` start left closed; set only while it is held. */
  private heldIngress: (() => Promise<void>) | null = null

  constructor(
    private readonly parts: {
      run: Pick<HookServerRun, 'fence'>
      persistence: Pick<StatusPersistence, 'filePath'>
      restored: Pick<RestoredStatus, 'hydrate'>
      modelWaits: Pick<TerminalModelWaits, 'resumeRestoredTurns'>
      openDialogs: Pick<OpenDialogRenewals, 'arm'>
      launchAuthority: Pick<LaunchAuthority, 'captureRestored' | 'tokenHashes'>
      runtimeEnv: Pick<HookServerRuntimeEnv, 'endpointDir'>
      aliases: Pick<PaneKeyAliases, 'resolve'>
      spool: Pick<SpoolHookReplay, 'replay'>
      presence: Pick<AgentPresenceChecks, 'check'>
      helperKills: Pick<ClaudeHelperKills, 'activate'>
    }
  ) {}

  get isLoaded(): boolean {
    return this.loaded
  }

  holdIngress(open: (() => Promise<void>) | null): void {
    this.heldIngress = open
  }

  get isIngressHeld(): boolean {
    return this.heldIngress !== null
  }

  takeHeldIngress(): (() => Promise<void>) | null {
    const open = this.heldIngress
    this.heldIngress = null
    return open
  }

  load(): Promise<void> {
    // A held load skips the spool, so it is never shared: the open's own load must be the one that drains it.
    if (this.heldIngress) {
      return this.loadNow()
    }
    this.loading ??= this.loadNow().finally(() => {
      this.loading = null
    })
    return this.loading
  }

  /** Settles once replayed hooks are in and each replayed pane's agent was probed once. */
  whenRestoredOwnersChecked(): Promise<void> {
    return (this.loading ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => this.restoredOwnersChecked)
  }

  /** The next start loads again. */
  unload(): void {
    this.loaded = false
  }

  private async loadNow(): Promise<void> {
    const current = this.parts.run.fence()
    if (!this.loaded) {
      // Hydrate before binding so the first live hook sees restored ownership.
      if (this.parts.persistence.filePath) {
        this.parts.restored.hydrate()
        this.hydrated.emit()
        this.parts.modelWaits.resumeRestoredTurns()
        this.parts.openDialogs.arm()
      }
      this.parts.launchAuthority.captureRestored()
      // Held, the offline spool stays unread: draining consumes it, and no undo puts it back.
      if (this.heldIngress) {
        return
      }
      // Drain before binding so replay cannot race live hooks.
      if (this.parts.runtimeEnv.endpointDir) {
        const replayedPaneKeys = new Set<string>()
        await this.drainSpool(this.parts.runtimeEnv.endpointDir, current, replayedPaneKeys)
        if (!current()) {
          return
        }
        // Replayed owners may have died while Orca was down; probe each pane once.
        this.restoredOwnersChecked = Promise.allSettled(
          [...replayedPaneKeys].map((paneKey) => this.parts.presence.check(paneKey))
        ).then(() => undefined)
      }
      this.loaded = true
      this.parts.helperKills.activate()
    }
  }

  private drainSpool(
    endpointDir: string,
    current: () => boolean,
    replayedPaneKeys: Set<string>
  ): Promise<unknown> {
    // Why: records replay in order, so a per-record allowance would add up across panes.
    const answerBy = hookRootAnswerDeadline()
    return drainAgentHookSpoolAsync({
      endpointDir,
      getPersistedLaunchTokenHash: (paneKey) =>
        this.parts.launchAuthority.tokenHashes.get(this.parts.aliases.resolve(paneKey)),
      ingest: async (record: SpoolRecord) => {
        if (!current()) {
          throw new Error('Status hook spool replay interrupted')
        }
        await this.parts.spool.replay(record, answerBy)
        replayedPaneKeys.add(this.parts.aliases.resolve(record.paneKey))
      }
    })
  }
}
