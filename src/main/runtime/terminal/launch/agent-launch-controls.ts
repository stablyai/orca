import { resolveTerminalStartupCwd } from '#shared/shell/launch/terminal-startup-cwd'
import { RuntimeAgentSessionCreation } from '../../session-construction/agent-session/runtime-agent-session-creation'
import { RuntimeAgentSessionResumption } from '../../session-construction/agent-session/runtime-agent-session-resumption'
import { AgentTerminalLaunches } from './agent-terminal-launches'
import { RemoteTerminalCreates } from './remote-terminal-creates'
import { RuntimeAgentLaunchPreparation } from './runtime-agent-launch-preparation'
import type { TerminalLaunches, TerminalLaunchesDeps } from './terminal-launches-contract'

export type AgentLaunchControls = ReturnType<typeof createAgentLaunchControls>

/** The controllers that start agents in terminals: their command lines, their sessions, and a client's repeated create. */
export function createAgentLaunchControls(
  deps: TerminalLaunchesDeps,
  {
    createTerminal,
    resolveAgentLaunchRuntime
  }: Pick<TerminalLaunches, 'createTerminal' | 'resolveAgentLaunchRuntime'>
) {
  const { host, records, catalog, ptyHost, sessions, chatHost, startupPrompts, registry } = deps
  const { budgetCoverage } = deps

  const resolveLaunchScope = (
    selector: string,
    options?: Parameters<typeof catalog.resolveTerminalWorkspaceLaunchScope>[2]
  ) => catalog.resolveTerminalWorkspaceLaunchScope(selector, undefined, options)

  const remoteTerminalCreates = new RemoteTerminalCreates({
    resolveLaunchScope,
    getPtyController: () => ptyHost.ptyController,
    adoptTerminalHandle: (ptyId, handle) => records.providerTerminalHandles.adopt(ptyId, handle),
    recordPty: (ptyId, worktreeId, fields) =>
      registry().recordPtyWorktree(ptyId, worktreeId, fields),
    issueHandle: (pty) => records.issuePtyHandle(pty),
    reattach: (ptyId) => ptyHost.mainDaemonAttachments.reconcile(ptyId)
  })

  const preparation = new RuntimeAgentLaunchPreparation({
    getStore: () => host.store,
    getRuntimeId: () => host.runtimeId,
    getAccounts: () => host.accounts,
    ensureStructuredAgentSessionHost: () => chatHost.ensureStructuredAgentSessionHost(),
    assertBudgetAllowed: (workspaceId) => budgetCoverage.assertLaunchAllowed(workspaceId),
    beginBudgetWork: (...work) => budgetCoverage.beginLaunch(...work)
  })

  const agentSessionCreation = new RuntimeAgentSessionCreation({
    getStore: () => host.store,
    getRuntimeId: () => host.runtimeId,
    getLocalProvider: () => host.getLocalProvider(),
    resolveLaunchScope,
    resolveStartupCwd: (workspace, cwd) => resolveTerminalStartupCwd(workspace.path, cwd),
    createTerminal,
    reconcileTerminalCreate: (...args) => remoteTerminalCreates.reconcile(...args)
  })

  const agentSessionResumption = new RuntimeAgentSessionResumption({
    getStore: () => host.store,
    getLocalProvider: () => host.getLocalProvider(),
    getWorkspaceSession: (worktreeId) => sessions.getWorkspaceSessionForWorktree(worktreeId),
    readProviderSessionRows: (paneKey) => host.inputs.getAgentProviderSessionRowsForPane?.(paneKey),
    resolveLaunchScope,
    createClaim: (claim) => host.agentSessionClaimSigner.createClaim(claim),
    resolveAgentLaunchRuntime,
    createTerminal
  })

  const agentTerminalLaunches = new AgentTerminalLaunches(
    {
      getStore: () => host.store,
      resolveWorktree: (selector) => catalog.resolveGitWorktreeSelector(selector),
      createTerminal,
      deliverStartupFollowup: (...args) => startupPrompts.deliverStartupFollowup(...args)
    },
    records.terminalRunFacts
  )

  return {
    remoteTerminalCreates,
    preparation,
    agentSessionCreation,
    agentSessionResumption,
    agentTerminalLaunches
  }
}
