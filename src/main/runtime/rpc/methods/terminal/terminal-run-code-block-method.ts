import { randomUUID } from 'node:crypto'
import { defineMethod } from '../../core'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import {
  TerminalCodeBlockRunStarted,
  TerminalRunCodeBlock
} from '#shared/rpc-contract/terminal/terminal-unary-params'
import { codeBlockRunHostCommand } from '#shared/code-block-terminal-run-request'
import { CODE_BLOCK_RUN_HARD_TIMEOUT_MS } from '#shared/code-block-terminal-run'
import { resolveStartupShell } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { resolveLocalWindowsAgentStartupShell } from '#shared/shell/launch/windows-terminal-shell'
import { agentLaunchPlatformForScope } from '../../../terminal/launch/agent-launch-scope-runtime'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import { resolveWindowsGitBashShellOverrideAsync } from '../../../../pty/shell-startup/git-bash-shell-override'

// A minute past the client's own cap, so a connected client reports the timeout itself first.
const CODE_BLOCK_RUN_HOST_CAP_MS = CODE_BLOCK_RUN_HARD_TIMEOUT_MS + 60_000

export const TERMINAL_RUN_CODE_BLOCK_METHODS = [
  defineLayoutWriteMethod({
    name: 'terminal.runCodeBlock',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: TerminalRunCodeBlock,
    handler: async (params, { runtime }) => {
      const store = runtime.parts.host.requireStore()
      // Read only: a refused run must not prepare a push target; createTerminal below does that for an accepted one.
      const workspace = await runtime.parts.catalog.resolveTerminalWorkspaceLaunchScope(
        params.worktree,
        undefined,
        {
          readOnly: true
        }
      )
      // A \\wsl$ cwd opens wsl.exe whatever the project runtime or Terminal shell says.
      const platform =
        !workspace.connectionId && isWslUncPath(workspace.path)
          ? 'linux'
          : agentLaunchPlatformForScope(store, workspace)
      // Git Bash goes by its path: one gone by spawn time fails to start instead of opening PowerShell.
      const windowsShell =
        platform === 'win32' && !workspace.connectionId
          ? (
              await resolveWindowsGitBashShellOverrideAsync(
                store.getSettings().terminalWindowsShell
              )
            )?.trim() || 'powershell.exe'
          : undefined
      const shell = resolveStartupShell(
        platform,
        resolveLocalWindowsAgentStartupShell({
          platform,
          isRemote: Boolean(workspace.connectionId),
          terminalWindowsShell: windowsShell
        })
      )
      // Per run and made here, so neither the block nor the client can end its read early.
      const mark = `__orca_run_${randomUUID().replaceAll('-', '')}`
      const { command, env } = codeBlockRunHostCommand(
        { script: params.script, shell: params.shell },
        shell,
        mark
      )
      // Expected before the spawn: the shell types the line once ready, which may beat createTerminal's return.
      const runs = runtime.parts.output.codeBlockRuns
      runs.expect(mark)
      // The workspace and directory checked above: a floating one gone meanwhile fails, not falls back.
      const terminal = await runtime.parts.launches
        .createTerminal(`id:${workspace.id}`, {
          wslUserAct: true,
          cwd: workspace.path,
          // Spawned in the shell the script was checked for, even if the setting changes meanwhile.
          ...(windowsShell ? { shellOverride: windowsShell } : {}),
          command,
          env,
          startupCommandDelivery: 'shell-ready',
          title: 'Code block',
          focus: false,
          activate: false,
          presentation: 'background'
        })
        .catch((error: unknown) => {
          runs.forget(mark)
          throw error
        })
      runs.bind(mark, terminal)
      // The host's own cap: a client that reloaded or lost its link mid-run never closes the terminal.
      setTimeout(() => {
        runs.forget(mark)
        void runtime.parts.tabClose.closeTerminal(terminal.handle).catch(() => {})
      }, CODE_BLOCK_RUN_HOST_CAP_MS).unref()
      // A local desktop views the run's PTY by its id for Interact; others go through the handle.
      return { terminal: { handle: terminal.handle, ptyId: terminal.ptyId ?? null }, mark }
    }
  }),
  defineMethod({
    name: 'terminal.codeBlockRunStarted',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: TerminalCodeBlockRunStarted,
    handler: async (params, { runtime }) => {
      // Resolved as terminal.read resolves it: an unknown handle is not started, a stale one throws.
      // exitCode once the done mark printed, which a tail read can lose behind a descendant's output.
      const finished = runtime.parts.output.codeBlockRuns.finishedOn(params.mark, params.terminal)
      if (finished) {
        return finished
      }
      const ptyId = runtime.parts.records.resolveLiveLeafForHandle(params.terminal)?.ptyId
      return ptyId
        ? runtime.parts.output.codeBlockRuns.stateOn(params.mark, ptyId)
        : { started: false }
    }
  })
]
