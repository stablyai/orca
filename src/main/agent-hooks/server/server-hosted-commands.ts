import type { AgentHookServerLifecycle } from './server-lifecycle'
import { AgentHookServerHostedBridge } from './server-hosted-bridge'

/** Forwards main-side mutating calls to the agent-hook utility host when hosted mode is active. */
export abstract class AgentHookServerHostedCommands extends AgentHookServerHostedBridge {
  override ingestRemote(...args: Parameters<AgentHookServerLifecycle['ingestRemote']>): void {
    if (this.hostedClient?.isActive) {
      this.hostedClient.sendCommand('ingestRemote', args)
      return
    }
    super.ingestRemote(...args)
  }

  override beginRemoteRelaySession(
    ...args: Parameters<AgentHookServerLifecycle['beginRemoteRelaySession']>
  ): void {
    this.hostedClient?.sendCommand('beginRemoteRelaySession', args)
    super.beginRemoteRelaySession(...args)
  }

  override setStatusHooksEnabled(enabled: boolean): void {
    this.hostedClient?.sendCommand('setStatusHooksEnabled', [enabled])
    super.setStatusHooksEnabled(enabled)
  }

  override dropStatusEntry(...args: Parameters<AgentHookServerLifecycle['dropStatusEntry']>): void {
    this.hostedClient?.sendCommand('dropStatusEntry', args)
    super.dropStatusEntry(...args)
  }

  override dropStatusEntriesByTabPrefix(
    ...args: Parameters<AgentHookServerLifecycle['dropStatusEntriesByTabPrefix']>
  ): void {
    this.hostedClient?.sendCommand('dropStatusEntriesByTabPrefix', args)
    super.dropStatusEntriesByTabPrefix(...args)
  }

  override dropStatusEntriesForRemovedWorktree(
    ...args: Parameters<AgentHookServerLifecycle['dropStatusEntriesForRemovedWorktree']>
  ): void {
    this.hostedClient?.sendCommand('dropStatusEntriesForRemovedWorktree', args)
    super.dropStatusEntriesForRemovedWorktree(...args)
  }

  override dropPersistedStatusEntry(
    ...args: Parameters<AgentHookServerLifecycle['dropPersistedStatusEntry']>
  ): ReturnType<AgentHookServerLifecycle['dropPersistedStatusEntry']> {
    this.hostedClient?.sendCommand('dropPersistedStatusEntry', args)
    return super.dropPersistedStatusEntry(...args)
  }

  override dropPersistedStatusEntries(
    ...args: Parameters<AgentHookServerLifecycle['dropPersistedStatusEntries']>
  ): ReturnType<AgentHookServerLifecycle['dropPersistedStatusEntries']> {
    this.hostedClient?.sendCommand('dropPersistedStatusEntries', args)
    return super.dropPersistedStatusEntries(...args)
  }

  override clearPaneState(...args: Parameters<AgentHookServerLifecycle['clearPaneState']>): void {
    this.hostedClient?.sendCommand('clearPaneState', args)
    super.clearPaneState(...args)
  }

  override registerPaneKeyAlias(
    ...args: Parameters<AgentHookServerLifecycle['registerPaneKeyAlias']>
  ): void {
    this.hostedClient?.sendCommand('registerPaneKeyAlias', args)
    super.registerPaneKeyAlias(...args)
  }

  override clearPaneKeyAliasesForPty(
    ...args: Parameters<AgentHookServerLifecycle['clearPaneKeyAliasesForPty']>
  ): void {
    this.hostedClient?.sendCommand('clearPaneKeyAliasesForPty', args)
    super.clearPaneKeyAliasesForPty(...args)
  }

  override transferPaneAuthority(
    ...args: Parameters<AgentHookServerLifecycle['transferPaneAuthority']>
  ): void {
    this.hostedClient?.sendCommand('transferPaneAuthority', args)
    super.transferPaneAuthority(...args)
  }

  override retirePaneAuthority(
    ...args: Parameters<AgentHookServerLifecycle['retirePaneAuthority']>
  ): void {
    this.hostedClient?.sendCommand('retirePaneAuthority', args)
    super.retirePaneAuthority(...args)
  }

  override restorePaneAuthority(
    ...args: Parameters<AgentHookServerLifecycle['restorePaneAuthority']>
  ): ReturnType<AgentHookServerLifecycle['restorePaneAuthority']> {
    this.hostedClient?.sendCommand('restorePaneAuthority', args)
    return super.restorePaneAuthority(...args)
  }

  override returnPaneAuthority(
    ...args: Parameters<AgentHookServerLifecycle['returnPaneAuthority']>
  ): void {
    this.hostedClient?.sendCommand('returnPaneAuthority', args)
    super.returnPaneAuthority(...args)
  }

  override retireSleepingPaneOnSpawn(
    ...args: Parameters<AgentHookServerLifecycle['retireSleepingPaneOnSpawn']>
  ): void {
    this.hostedClient?.sendCommand('retireSleepingPaneOnSpawn', args)
    super.retireSleepingPaneOnSpawn(...args)
  }

  override forgetRefusedPaneResume(
    ...args: Parameters<AgentHookServerLifecycle['forgetRefusedPaneResume']>
  ): void {
    this.hostedClient?.sendCommand('forgetRefusedPaneResume', args)
    super.forgetRefusedPaneResume(...args)
  }

  override recordLaunchResumeIdentity(
    ...args: Parameters<AgentHookServerLifecycle['recordLaunchResumeIdentity']>
  ): void {
    this.hostedClient?.sendCommand('recordLaunchResumeIdentity', args)
    super.recordLaunchResumeIdentity(...args)
  }

  override attestCompatibilityAuthority(
    ...args: Parameters<AgentHookServerLifecycle['attestCompatibilityAuthority']>
  ): ReturnType<AgentHookServerLifecycle['attestCompatibilityAuthority']> {
    this.hostedClient?.sendCommand('attestCompatibilityAuthority', args)
    return super.attestCompatibilityAuthority(...args)
  }

  override pruneUnplacedPanes(
    ...args: Parameters<AgentHookServerLifecycle['pruneUnplacedPanes']>
  ): void {
    this.hostedClient?.sendCommand('pruneUnplacedPanes', args)
    super.pruneUnplacedPanes(...args)
  }

  override inferInterrupt(
    ...args: Parameters<AgentHookServerLifecycle['inferInterrupt']>
  ): boolean {
    if (this.hostedClient?.isActive) {
      void this.hostedClient.callRpc('inferInterrupt', args).catch(() => undefined)
    }
    return super.inferInterrupt(...args)
  }

  override inferQuestionAnswered(
    ...args: Parameters<AgentHookServerLifecycle['inferQuestionAnswered']>
  ): boolean {
    if (this.hostedClient?.isActive) {
      void this.hostedClient.callRpc('inferQuestionAnswered', args).catch(() => undefined)
    }
    return super.inferQuestionAnswered(...args)
  }

  override forgetAgentExit(...args: Parameters<AgentHookServerLifecycle['forgetAgentExit']>): void {
    this.hostedClient?.sendCommand('forgetAgentExit', args)
    super.forgetAgentExit(...args)
  }

  override forgetAgentExitBefore(
    ...args: Parameters<AgentHookServerLifecycle['forgetAgentExitBefore']>
  ): void {
    this.hostedClient?.sendCommand('forgetAgentExitBefore', args)
    super.forgetAgentExitBefore(...args)
  }

  override settleTerminalPaneSleep(
    ...args: Parameters<AgentHookServerLifecycle['settleTerminalPaneSleep']>
  ): boolean {
    this.hostedClient?.sendCommand('settleTerminalPaneSleep', args)
    return super.settleTerminalPaneSleep(...args)
  }

  override whenRestoredOwnersChecked(): Promise<void> {
    if (this.hostedClient?.isActive) {
      return this.hostedClient.callRpc('whenRestoredOwnersChecked', []).then(
        () => undefined,
        () => undefined
      )
    }
    return super.whenRestoredOwnersChecked()
  }
}
