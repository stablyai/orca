import { randomUUID } from 'node:crypto'
import { defineMethod } from '../../core'
import { TerminalRunCodeBlock } from '../../../../../shared/rpc-contract/terminal/terminal-unary-params'
import { codeBlockRunHostCommand } from '../../../../../shared/code-block-terminal-run-request'
import { resolveStartupShell } from '../../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { resolveLocalWindowsAgentStartupShell } from '../../../../../shared/shell/launch/windows-terminal-shell'
import { agentLaunchPlatformForScope } from '../../../terminal/launch/agent-launch-scope-runtime'

export const TERMINAL_RUN_CODE_BLOCK_METHODS = [
  defineMethod({
    name: 'terminal.runCodeBlock',
    permission: 'workspace',
    params: TerminalRunCodeBlock,
    handler: async (params, { runtime }) => {
      const store = runtime.requireStore()
      const workspace = await runtime.resolveTerminalWorkspaceLaunchScope(params.worktree)
      const platform = agentLaunchPlatformForScope(store, workspace)
      const shell = resolveStartupShell(
        platform,
        resolveLocalWindowsAgentStartupShell({
          platform,
          isRemote: Boolean(workspace.connectionId),
          terminalWindowsShell: store.getSettings().terminalWindowsShell
        })
      )
      // Per run and made here, so neither the block nor the client can end its read early.
      const mark = `__orca_run_${randomUUID().replaceAll('-', '')}`
      const command = codeBlockRunHostCommand(
        { script: params.script, shell: params.shell },
        shell,
        mark
      )
      const terminal = await runtime.createTerminal(params.worktree, {
        wslUserAct: true,
        command,
        startupCommandDelivery: 'shell-ready',
        title: 'Code block',
        focus: false,
        activate: false,
        presentation: 'background'
      })
      return { terminal: { handle: terminal.handle }, mark }
    }
  })
]
