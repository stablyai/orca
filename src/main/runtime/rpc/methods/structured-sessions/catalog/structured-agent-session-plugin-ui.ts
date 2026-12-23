import { STRUCTURED_AGENT_SESSION_MOD_PANE_METHODS } from '../mod-panes/structured-agent-session-mod-panes'
import { STRUCTURED_AGENT_SESSION_MCP_APP_METHODS } from './structured-agent-session-mcp-app'

/** What a plugin draws inside the chat: an MCP server's apps and a Claude Code mod's panes. */
export const STRUCTURED_AGENT_SESSION_PLUGIN_UI_METHODS = [
  ...STRUCTURED_AGENT_SESSION_MCP_APP_METHODS,
  ...STRUCTURED_AGENT_SESSION_MOD_PANE_METHODS
]
