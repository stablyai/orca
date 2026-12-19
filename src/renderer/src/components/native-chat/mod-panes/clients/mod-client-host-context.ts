import { createContext } from 'react'
import type {
  AgentSessionModPaneOperation,
  AgentSessionModPaneResult,
  AgentSessionModSiteComponent
} from '../../../../../../shared/agent-session/mod-panes/agent-session-mod-panes'

/** Where a drawing's mini-apps belong, and the code each plugin's run. */
export type ModClientHost = {
  component: AgentSessionModSiteComponent | 'Pane'
  instanceId: string
  hashes: Record<string, string>
  act: (operation: AgentSessionModPaneOperation) => Promise<AgentSessionModPaneResult>
}

export const ModClientHostContext = createContext<ModClientHost | null>(null)
