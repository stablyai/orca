import { randomUUID } from 'node:crypto'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import { TerminalRunCodeBlock } from '../../../../../shared/rpc-contract/terminal/terminal-unary-params'
import { codeBlockRunHostCommand } from '../../../../../shared/code-block-terminal-run-request'
import { resolveStartupShell } from '../../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { resolveLocalWindowsAgentStartupShell } from '../../../../../shared/shell/launch/windows-terminal-shell'
import { agentLaunchPlatformForScope } from '../../../terminal/launch/agent-launch-scope-runtime'

export const TERMINAL_RUN_CODE_BLOCK_METHODS = [
  defineLayoutWriteMethod({
    name: 'terminal.runCodeBlock',
    permission: 'workspace',
    share: 'not-shared',
    params: TerminalRunCodeBlock,
    handler: async (params, { runtime }) => {
      const store = runtime.requireStore()
      // A Play press is the user's act, so a stopped WSL distro may start, as the terminal below would.
      const workspace = await runtime.resolveTerminalWorkspaceLaunchScope(
        params.worktree,
        undefined,
        {
          wslUserAct: true
        }
      )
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
      // A local desktop views the run's PTY by its id for Interact; others go through the handle.
      return { terminal: { handle: terminal.handle, ptyId: terminal.ptyId ?? null }, mark }
    }
  })
]
