import { createServer } from 'node:http'
import { join } from 'node:path'
import {
  AgentHookStartup,
  listenForAgentHooks
} from '#shared/agent-hook-listener/transport/agent-hook-startup'
import type { PaneClaudeAgentViews } from '../claude/pane-claude-agent-views'
import type { LocalHookAdmission } from '../ingest/local-hook-admission'
import type { OpenCodeSessionBindingLoop } from '../ingest/opencode-session-binding-loop'
import type { StatusPersistence } from '../persistence/status-persistence'
import type { StatusRowIdentities } from '../rows/status-row-identities'
import type { ClaudeHelperKills } from '../turns/claude-helper-kills'
import type { HookTranscriptPolls } from '../turns/hook-transcript-polls'
import type { HookRequestHandler } from './hook-request-handler'
import type { HookServerRun } from './hook-server-run'
import type { HookServerRuntimeEnv } from './hook-server-runtime-env'
import type { HookServerStartOptions } from './hook-server-start-options'
import type { StatusHookOwner } from './status-hook-owner'
import type { StatusHookSwitch } from './status-hook-switch'

/** Opens and closes the hook server. The saved status is back and the spool drained before it
 *  listens, so no live hook sees a pane whose owner is still unread. */
export class HookServerLifecycle {
  private readonly startup = new AgentHookStartup()

  constructor(
    private readonly parts: {
      run: HookServerRun
      owner: StatusHookOwner
      statusHooks: Pick<StatusHookSwitch, 'set'>
      localHooks: Pick<LocalHookAdmission, 'takeOptions' | 'updatePaneAgentReader'>
      runtimeEnv: HookServerRuntimeEnv
      identities: Pick<StatusRowIdentities, 'setStatusFilePath'>
      persistence: Pick<StatusPersistence, 'close'>
      claudeViews: Pick<PaneClaudeAgentViews, 'restore'>
      requests: Pick<HookRequestHandler, 'handle'>
      helperKills: Pick<ClaudeHelperKills, 'activate'>
      transcriptPolls: Pick<HookTranscriptPolls, 'scheduleReplayed' | 'dropReplays'>
      openCodeSessionBinding: Pick<OpenCodeSessionBindingLoop, 'start'>
    }
  ) {}

  start(options?: HookServerStartOptions): Promise<void> {
    return this.startup.start((isCurrent) => this.startListener(options, isCurrent))
  }

  private async startListener(
    options: HookServerStartOptions | undefined,
    isCurrent: () => boolean
  ): Promise<void> {
    const { run, owner, runtimeEnv } = this.parts
    if (run.isOpen) {
      this.parts.localHooks.updatePaneAgentReader(options?.hookPaneAgent)
      if (options?.statusHooksEnabled !== undefined) {
        const { statusHooksEnabled, allowLocalHook, firstLocalHook } = options
        this.parts.statusHooks.set(statusHooksEnabled, allowLocalHook, firstLocalHook)
      }
      return
    }
    this.parts.localHooks.takeOptions(options)
    run.configure(options?.env, options?.statusHooksEnabled !== false)
    if (options?.userDataPath) {
      // Namespace dev endpoints per instance; packaged endpoints stay stable for PTY reconnect.
      const dir = runtimeEnv.configureEndpointPaths(options.userDataPath, options.endpointNamespace)
      this.parts.identities.setStatusFilePath(join(dir, 'last-status.json'))
    }
    run.issueToken()
    runtimeEnv.withdrawEndpointFile()
    this.parts.persistence.close()
    const openIngress = () => this.openIngress(options?.holdIngress === true, isCurrent)
    owner.holdIngress(options?.holdIngress ? openIngress : null)
    if (run.statusHooksEnabled) {
      await owner.load()
    }
    if (!isCurrent()) {
      return
    }
    if (runtimeEnv.endpointDir) {
      void this.parts.claudeViews.restore(join(runtimeEnv.endpointDir, 'claude-agent-views.json'))
    }
    await (options?.holdIngress ? undefined : openIngress())
  }

  /** Held, there is no server object yet, and the owner was loaded without draining the offline hook spool. */
  private async openIngress(wasHeld: boolean, isCurrent: () => boolean): Promise<void> {
    const { run, owner } = this.parts
    await (wasHeld && run.statusHooksEnabled && owner.load())
    if (!isCurrent()) {
      return
    }
    // Node ignores handler promises; the handler catches request errors internally.
    const server = createServer((req, res) => void this.parts.requests.handle(req, res, isCurrent))
    run.open(server)
    try {
      await listenForAgentHooks(
        server,
        0,
        isCurrent,
        () => {
          run.takePort(server.address())
          this.parts.helperKills.activate()
          this.parts.runtimeEnv.writeEndpointFile()
          this.parts.transcriptPolls.scheduleReplayed()
        },
        (error) => console.error('[agent-hooks] server error', error)
      )
    } catch (error) {
      this.close()
      throw error
    }
    if (isCurrent() && run.statusHooksEnabled) {
      this.parts.openCodeSessionBinding.start()
    }
  }

  /** Opens the listener, endpoint file and replay polls a `holdIngress` start left closed. Only once that `start` has resolved. */
  async openHeldIngress(): Promise<void> {
    await this.parts.owner.takeHeldIngress()?.()
  }

  /** Ends a start still under way; `close` ends the listener it opened. */
  abandonStart(): void {
    this.startup.stop()
  }

  close(): void {
    this.parts.owner.holdIngress(null)
    this.parts.transcriptPolls.dropReplays()
    this.parts.run.close()
    this.parts.runtimeEnv.withdrawEndpointFile()
  }
}
