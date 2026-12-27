import type { ClaudeAgentViewBridge } from '../../../claude/agent-view/agent-view-bridge'
import { clearAgentToolCallInputs } from '../../tool-events/agent-tool-input-cache'
import type { ClaudePaneContinuations } from '../claude/claude-pane-continuations'
import type { LocalHookAdmission } from '../ingest/local-hook-admission'
import type { OpenCodeSessionBindingLoop } from '../ingest/opencode-session-binding-loop'
import type { StatusPersistence } from '../persistence/status-persistence'
import type { ClaudeHelperKills } from '../turns/claude-helper-kills'
import type { PendingHookReads } from '../turns/pending-hook-reads'
import type { HookServerRun } from './hook-server-run'
import type { HookServerStartOptions } from './hook-server-start-options'
import type { StatusHookOwner } from './status-hook-owner'

/** Turns status hooks on and off, and lets another filter decide whose hooks count. */
export class StatusHookSwitch {
  constructor(
    private readonly parts: {
      run: Pick<HookServerRun, 'isOpen' | 'statusHooksEnabled' | 'supersede' | 'switchStatusHooks'>
      localHooks: Pick<LocalHookAdmission, 'updateFilter'>
      owner: Pick<StatusHookOwner, 'load'>
      helperKills: Pick<ClaudeHelperKills, 'activate' | 'restateShellEndWatches'>
      openCodeSessionBinding: Pick<OpenCodeSessionBindingLoop, 'start' | 'stop'>
      continuations: Pick<ClaudePaneContinuations, 'cancelAll'>
      claudeAgentViews: Pick<ClaudeAgentViewBridge, 'release'>
      persistence: Pick<StatusPersistence, 'flushSync'>
      pendingReads: Pick<PendingHookReads, 'cancelAllReplies' | 'cancelAllTranscriptWork'>
    }
  ) {}

  set(
    enabled: boolean,
    allowLocalHook?: HookServerStartOptions['allowLocalHook'],
    firstLocalHook?: HookServerStartOptions['firstLocalHook']
  ): void {
    const filterChanged = this.parts.localHooks.updateFilter(allowLocalHook, firstLocalHook)
    if (enabled === this.parts.run.statusHooksEnabled) {
      if (enabled && this.parts.run.isOpen && filterChanged) {
        this.parts.helperKills.activate()
        this.parts.openCodeSessionBinding.start()
      }
      return
    }
    this.parts.continuations.cancelAll()
    this.parts.run.supersede()
    if (!enabled) {
      clearAgentToolCallInputs()
      this.parts.claudeAgentViews.release()
      this.parts.persistence.flushSync()
      this.parts.openCodeSessionBinding.stop()
      this.parts.pendingReads.cancelAllReplies()
      this.parts.pendingReads.cancelAllTranscriptWork()
    }
    this.parts.run.switchStatusHooks(enabled)
    this.parts.helperKills.restateShellEndWatches()
    if (enabled && this.parts.run.isOpen) {
      void this.parts.owner.load().catch((error: unknown) => {
        console.error('[agent-hooks] status initialization failed', error)
      })
      this.parts.openCodeSessionBinding.start()
    }
  }
}
