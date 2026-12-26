import { createRuntimeAgentProjections } from '../../construction/runtime-agent-projections'
import { readIssuedTerminalHandlesFromIdentity } from '../../terminal/identity/terminal-issued-handle-reader'
import type { PaneAgentsDeps } from './pane-agents-contract'

/** Who works for whom among this runtime's agents, named by the handles its terminals already have. */
export function createPaneAgentProjections({
  mainSurfaces,
  host,
  orchestration,
  records,
  tabs
}: PaneAgentsDeps) {
  return createRuntimeAgentProjections(orchestration, {
    ...orchestration.agentOrchestrationDependencies(),
    hasPublishedScope: (id) => tabs().mobileSessionTabsByWorktree.has(id),
    issueLeafHandle: (leaf) => records.issueHandle(leaf),
    issuePtyHandle: (pty) => records.issuePtyHandle(pty),
    ...readIssuedTerminalHandlesFromIdentity(
      () => records.terminalIdentity,
      () => host.runtimeId,
      () => mainSurfaces.started?.surfaces()
    )
  })
}
