import { isTuiAgent } from '../catalog/tui-agent-config'
import type { TuiAgent } from '../catalog/tui-agent'

type AgentProject = {
  displayName?: string
  config?: { agentDefaults?: { agent?: string } }
}

/** Only the explicit agent prefix is a preference. A checkout named "nca" may belong to Codex. */
export function projectPreferredAgent(
  project: AgentProject | null | undefined
): TuiAgent | undefined {
  const configured = project?.config?.agentDefaults?.agent
  if (configured && isTuiAgent(configured)) {
    return configured
  }
  const name = project?.displayName
  if (typeof name !== 'string') {
    return undefined
  }
  if (name.startsWith('NCA · ')) {
    return 'nca'
  }
  if (name.startsWith('Codex · ')) {
    return 'codex'
  }
  return undefined
}
