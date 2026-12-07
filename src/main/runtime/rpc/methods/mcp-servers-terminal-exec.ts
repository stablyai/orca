// mcpServers.terminalExec: `orca agent exec`, from an agent's PATH shim in a local terminal.
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { McpServerTerminalExec } from '../../../../shared/rpc-contract/mcp-servers-params'
import { defineMethod, notShared } from '../core'

export const MCP_SERVER_TERMINAL_EXEC_METHOD = defineMethod({
  // The answer carries the relay token, so, as for connect, this host's own CLI is the only
  // caller it serves. SSH, WSL and Windows terminals keep their agents' plain launch.
  name: 'mcpServers.terminalExec',
  ...notShared('workspace'),
  params: McpServerTerminalExec,
  handler: async (params, context) => {
    const { agent, terminal, ...launch } = params
    const pty =
      context.pairedDeviceId === undefined && process.platform !== 'win32'
        ? context.runtime.localTerminalMcpPty(terminal)
        : null
    if (!pty || !isTuiAgent(agent)) {
      return { launch: null }
    }
    const { terminalMcpPromptLaunch } =
      await import('../../../mcp-servers/terminal/terminal-mcp-prompt-launch')
    return { launch: await terminalMcpPromptLaunch({ ...launch, agent, pty }) }
  }
})
