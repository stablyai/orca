import type { AgentHookServer } from '../server/agent-hook-server'
import type { AgentHookHostCommand, AgentHookHostRpc } from './agent-hook-host-protocol'

/** Typed dispatch for main -> host fire-and-forget commands (avoids dynamic Reflect calls). */
export function dispatchAgentHookHostCommand(
  server: AgentHookServer,
  command: AgentHookHostCommand
): void {
  switch (command.method) {
    case 'setStatusHooksEnabled':
      server.setStatusHooksEnabled(...command.args)
      break
    case 'ingestRemote':
      server.ingestRemote(...command.args)
      break
    case 'beginRemoteRelaySession':
      server.beginRemoteRelaySession(...command.args)
      break
    case 'dropStatusEntry':
      server.dropStatusEntry(...command.args)
      break
    case 'dropStatusEntriesByTabPrefix':
      server.dropStatusEntriesByTabPrefix(...command.args)
      break
    case 'dropStatusEntriesForRemovedWorktree':
      server.dropStatusEntriesForRemovedWorktree(...command.args)
      break
    case 'dropPersistedStatusEntry':
      server.dropPersistedStatusEntry(...command.args)
      break
    case 'dropPersistedStatusEntries':
      server.dropPersistedStatusEntries(...command.args)
      break
    case 'clearPaneState':
      server.clearPaneState(...command.args)
      break
    case 'registerPaneKeyAlias':
      server.registerPaneKeyAlias(...command.args)
      break
    case 'clearPaneKeyAliasesForPty':
      server.clearPaneKeyAliasesForPty(...command.args)
      break
    case 'transferPaneAuthority':
      server.transferPaneAuthority(...command.args)
      break
    case 'retirePaneAuthority':
      server.retirePaneAuthority(...command.args)
      break
    case 'restorePaneAuthority':
      server.restorePaneAuthority(...command.args)
      break
    case 'returnPaneAuthority':
      server.returnPaneAuthority(...command.args)
      break
    case 'retireSleepingPaneOnSpawn':
      server.retireSleepingPaneOnSpawn(...command.args)
      break
    case 'forgetRefusedPaneResume':
      server.forgetRefusedPaneResume(...command.args)
      break
    case 'recordLaunchResumeIdentity':
      server.recordLaunchResumeIdentity(...command.args)
      break
    case 'attestCompatibilityAuthority':
      server.attestCompatibilityAuthority(...command.args)
      break
    case 'pruneUnplacedPanes':
      server.pruneUnplacedPanes(...command.args)
      break
    case 'forgetAgentExit':
      server.forgetAgentExit(...command.args)
      break
    case 'forgetAgentExitBefore':
      server.forgetAgentExitBefore(...command.args)
      break
    case 'settleTerminalPaneSleep':
      server.settleTerminalPaneSleep(...command.args)
      break
  }
}

/** Typed dispatch for main -> host RPC calls. */
export async function dispatchAgentHookHostRpc(
  server: AgentHookServer,
  rpc: AgentHookHostRpc
): Promise<unknown> {
  switch (rpc.method) {
    case 'inferInterrupt':
      return server.inferInterrupt(...rpc.args)
    case 'inferQuestionAnswered':
      return server.inferQuestionAnswered(...rpc.args)
    case 'whenRestoredOwnersChecked':
      return await server.whenRestoredOwnersChecked(...rpc.args)
    case 'flushStatusPersistSync':
      return server.flushStatusPersistSync(...rpc.args)
  }
}
