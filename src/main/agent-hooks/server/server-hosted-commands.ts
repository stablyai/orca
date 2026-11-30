import type { AgentHookServerLifecycle } from './server-lifecycle'
import { AgentHookServerHostedBridge } from './server-hosted-bridge'

/** Forwards main-side mutating calls to the agent-hook utility host when hosted mode is active. */
export abstract class AgentHookServerHostedCommands extends AgentHookServerHostedBridge {
  override ingestRemote(...args: Parameters<AgentHookServerLifecycle['ingestRemote']>): void {
    if (this.hostedClient?.isActive) {
      this.hostedClient.sendCommand({ method: 'ingestRemote', args })
      return
    }
    super.ingestRemote(...args)
  }

  override beginRemoteRelaySession(
    ...args: Parameters<AgentHookServerLifecycle['beginRemoteRelaySession']>
  ): void {
    this.hostedClient?.sendCommand({ method: 'beginRemoteRelaySession', args })
    super.beginRemoteRelaySession(...args)
  }

  override setStatusHooksEnabled(enabled: boolean): void {
    this.hostedClient?.sendCommand({ method: 'setStatusHooksEnabled', args: [enabled] })
    super.setStatusHooksEnabled(enabled)
  }

  override dropStatusEntry(...args: Parameters<AgentHookServerLifecycle['dropStatusEntry']>): void {
    this.hostedClient?.sendCommand({ method: 'dropStatusEntry', args })
    super.dropStatusEntry(...args)
  }

  override dropStatusEntriesByTabPrefix(
    ...args: Parameters<AgentHookServerLifecycle['dropStatusEntriesByTabPrefix']>
  ): void {
    this.hostedClient?.sendCommand({ method: 'dropStatusEntriesByTabPrefix', args })
    super.dropStatusEntriesByTabPrefix(...args)
  }

  override dropStatusEntriesForRemovedWorktree(
    ...args: Parameters<AgentHookServerLifecycle['dropStatusEntriesForRemovedWorktree']>
  ): void {
    this.hostedClient?.sendCommand({ method: 'dropStatusEntriesForRemovedWorktree', args })
    super.dropStatusEntriesForRemovedWorktree(...args)
  }

  override dropPersistedStatusEntry(
    ...args: Parameters<AgentHookServerLifecycle['dropPersistedStatusEntry']>
  ): ReturnType<AgentHookServerLifecycle['dropPersistedStatusEntry']> {
    this.hostedClient?.sendCommand({ method: 'dropPersistedStatusEntry', args })
    return super.dropPersistedStatusEntry(...args)
  }

  override dropPersistedStatusEntries(
    ...args: Parameters<AgentHookServerLifecycle['dropPersistedStatusEntries']>
  ): ReturnType<AgentHookServerLifecycle['dropPersistedStatusEntries']> {
    this.hostedClient?.sendCommand({ method: 'dropPersistedStatusEntries', args })
    return super.dropPersistedStatusEntries(...args)
  }

  override clearPaneState(...args: Parameters<AgentHookServerLifecycle['clearPaneState']>): void {
    this.hostedClient?.sendCommand({ method: 'clearPaneState', args })
    super.clearPaneState(...args)
  }

  override registerPaneKeyAlias(
    ...args: Parameters<AgentHookServerLifecycle['registerPaneKeyAlias']>
  ): void {
    this.hostedClient?.sendCommand({ method: 'registerPaneKeyAlias', args })
    super.registerPaneKeyAlias(...args)
  }

  override clearPaneKeyAliasesForPty(
    ...args: Parameters<AgentHookServerLifecycle['clearPaneKeyAliasesForPty']>
  ): void {
    this.hostedClient?.sendCommand({ method: 'clearPaneKeyAliasesForPty', args })
    super.clearPaneKeyAliasesForPty(...args)
  }

  override transferPaneAuthority(
    ...args: Parameters<AgentHookServerLifecycle['transferPaneAuthority']>
  ): void {
    this.hostedClient?.sendCommand({ method: 'transferPaneAuthority', args })
    super.transferPaneAuthority(...args)
  }

  override retirePaneAuthority(
    ...args: Parameters<AgentHookServerLifecycle['retirePaneAuthority']>
  ): void {
    this.hostedClient?.sendCommand({ method: 'retirePaneAuthority', args })
    super.retirePaneAuthority(...args)
  }

  override restorePaneAuthority(
    ...args: Parameters<AgentHookServerLifecycle['restorePaneAuthority']>
  ): ReturnType<AgentHookServerLifecycle['restorePaneAuthority']> {
    this.hostedClient?.sendCommand({ method: 'restorePaneAuthority', args })
    return super.restorePaneAuthority(...args)
  }

  override returnPaneAuthority(
    ...args: Parameters<AgentHookServerLifecycle['returnPaneAuthority']>
  ): void {
    this.hostedClient?.sendCommand({ method: 'returnPaneAuthority', args })
    super.returnPaneAuthority(...args)
  }

  override retireSleepingPaneOnSpawn(
    ...args: Parameters<AgentHookServerLifecycle['retireSleepingPaneOnSpawn']>
  ): void {
    this.hostedClient?.sendCommand({ method: 'retireSleepingPaneOnSpawn', args })
    super.retireSleepingPaneOnSpawn(...args)
  }

  override forgetRefusedPaneResume(
    ...args: Parameters<AgentHookServerLifecycle['forgetRefusedPaneResume']>
  ): void {
    this.hostedClient?.sendCommand({ method: 'forgetRefusedPaneResume', args })
    super.forgetRefusedPaneResume(...args)
  }

  override recordLaunchResumeIdentity(
    ...args: Parameters<AgentHookServerLifecycle['recordLaunchResumeIdentity']>
  ): void {
    this.hostedClient?.sendCommand({ method: 'recordLaunchResumeIdentity', args })
    super.recordLaunchResumeIdentity(...args)
  }

  override attestCompatibilityAuthority(
    ...args: Parameters<AgentHookServerLifecycle['attestCompatibilityAuthority']>
  ): ReturnType<AgentHookServerLifecycle['attestCompatibilityAuthority']> {
    this.hostedClient?.sendCommand({ method: 'attestCompatibilityAuthority', args })
    return super.attestCompatibilityAuthority(...args)
  }

  override pruneUnplacedPanes(
    ...args: Parameters<AgentHookServerLifecycle['pruneUnplacedPanes']>
  ): void {
    this.hostedClient?.sendCommand({ method: 'pruneUnplacedPanes', args })
    super.pruneUnplacedPanes(...args)
  }

  override inferInterrupt(
    ...args: Parameters<AgentHookServerLifecycle['inferInterrupt']>
  ): boolean {
    if (this.hostedClient?.isActive) {
      void this.hostedClient.callRpc({ method: 'inferInterrupt', args }).catch(() => undefined)
    }
    return super.inferInterrupt(...args)
  }

  override inferQuestionAnswered(
    ...args: Parameters<AgentHookServerLifecycle['inferQuestionAnswered']>
  ): boolean {
    if (this.hostedClient?.isActive) {
      void this.hostedClient
        .callRpc({ method: 'inferQuestionAnswered', args })
        .catch(() => undefined)
    }
    return super.inferQuestionAnswered(...args)
  }

  override forgetAgentExit(...args: Parameters<AgentHookServerLifecycle['forgetAgentExit']>): void {
    this.hostedClient?.sendCommand({ method: 'forgetAgentExit', args })
    super.forgetAgentExit(...args)
  }

  override forgetAgentExitBefore(
    ...args: Parameters<AgentHookServerLifecycle['forgetAgentExitBefore']>
  ): void {
    this.hostedClient?.sendCommand({ method: 'forgetAgentExitBefore', args })
    super.forgetAgentExitBefore(...args)
  }

  override settleTerminalPaneSleep(
    ...args: Parameters<AgentHookServerLifecycle['settleTerminalPaneSleep']>
  ): boolean {
    this.hostedClient?.sendCommand({ method: 'settleTerminalPaneSleep', args })
    return super.settleTerminalPaneSleep(...args)
  }

  override whenRestoredOwnersChecked(): Promise<void> {
    if (this.hostedClient?.isActive) {
      return this.hostedClient.callRpc({ method: 'whenRestoredOwnersChecked', args: [] }).then(
        () => undefined,
        () => undefined
      )
    }
    return super.whenRestoredOwnersChecked()
  }
}
