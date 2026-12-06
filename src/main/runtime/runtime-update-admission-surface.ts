import type { OrcaRuntimeService } from './orca-runtime'
import type { RuntimeUpdateAdmission } from './runtime-update-admission'

// These entrypoints cover headless callers as well as timers and automation callbacks.
export const UPDATE_MUTATIONS = [
  'createTerminal',
  'splitTerminal',
  'closeTerminal',
  'closeTerminalTab',
  'closeTerminalsForWorktree',
  'sleepTerminalsForWorktree',
  'stopExactTerminalsForWorktree',
  'handleAgentTeamsTmuxCompat',
  'prepareClaudeAgentTeamsLeader',
  'createMobileSessionTerminal',
  'closeMobileSessionTab',
  'moveMobileSessionTab',
  'updateMobileSessionPaneLayout',
  'setMobileSessionTabProps',
  'adoptTerminalOrphans',
  'createAgentSession',
  'ensureAgentSession',
  'stopTerminalsForWorktree',
  'sleepManagedWorktree',
  'createManagedWorktree',
  'removeManagedWorktree',
  'createFolderWorkspace',
  'updateFolderWorkspace',
  'deleteFolderWorkspace',
  'teardownMissingManagedWorktreeTerminals',
  'removeProject',
  'deleteProjectHostSetup',
  'deleteProjectGroup'
] as const satisfies readonly (keyof OrcaRuntimeService)[]

type RuntimeMutation = (...args: never[]) => unknown
type RuntimeMutationSurface = Partial<Record<(typeof UPDATE_MUTATIONS)[number], RuntimeMutation>>
const installed = new WeakSet<RuntimeMutationSurface>()

export function installRuntimeUpdateAdmission(
  runtime: RuntimeMutationSurface,
  admission: RuntimeUpdateAdmission
): void {
  if (installed.has(runtime)) {
    return
  }
  installed.add(runtime)
  for (const name of UPDATE_MUTATIONS) {
    const method = runtime[name]
    if (typeof method !== 'function') {
      continue
    }
    Object.defineProperty(runtime, name, {
      configurable: true,
      writable: true,
      value: (...args: never[]) => admission.run(() => method.call(runtime, ...args))
    })
  }
}

const UPDATE_RPC_MUTATIONS = new Set([
  'agent.launch',
  'agent.launchReplay',
  'bots.chat.open',
  'bots.groups.send',
  'bots.sendRunAgain',
  'bots.session.start',
  'layout.startWslHeldPanes',
  'repo.rm',
  'projectHostSetup.delete',
  'projectGroup.delete',
  'worktree.teardownMissingTerminals',
  'worktree.create',
  'worktree.rm',
  'worktree.sleep',
  'folderWorkspace.create',
  'folderWorkspace.update',
  'folderWorkspace.delete',
  'orchestration.workerStart',
  'orchestration.dispatch',
  'orchestration.run',
  'orchestration.runStop',
  'orchestration.workerStop',
  'orchestration.workerRelease',
  'orchestration.workerRetain',
  'terminal.create',
  'terminal.split',
  'terminal.close',
  'terminal.closeTab',
  'terminal.stop',
  'terminal.stopExact',
  'terminal.closeAll',
  'terminal.sleep',
  'agentTeams.tmuxCompat',
  'agentTeams.prepareLaunch',
  'terminal.createAgentSession',
  'terminal.ensureAgentSession',
  'session.tabs.createTerminal',
  'session.tabs.close',
  'session.tabs.closeLifecycle',
  'session.tabs.move',
  'session.tabs.updatePaneLayout',
  'session.tabs.setTabProps',
  'agentSession.create',
  'agentSession.close'
])

export function requiresRuntimeUpdateAdmission(method: string): boolean {
  return UPDATE_RPC_MUTATIONS.has(method)
}

export function withRuntimeUpdateAdmission<T>(
  runtime: OrcaRuntimeService,
  method: string,
  invoke: () => Promise<T>
): Promise<T> {
  const admission = runtime.updateAdmission
  return admission && requiresRuntimeUpdateAdmission(method) ? admission.run(invoke) : invoke()
}
