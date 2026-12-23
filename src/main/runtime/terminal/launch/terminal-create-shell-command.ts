import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { applyShellCommandWrapper } from '../../../../shared/shell-command-wrapper'
import { heldTerminalCreate } from '../../session-tabs/person/teammate-workspace-surfaces'
import type { TerminalCreateOptions } from './terminal-create-options'
import { inCallerTabGroup } from './caller-pane-placement'

export function prepareLaunchOptions(
  session: WorkspaceSessionState | null,
  worktreeId: string,
  opts: TerminalCreateOptions
): TerminalCreateOptions {
  const held = heldTerminalCreate({ id: worktreeId }, opts)
  const teamAware = held.command
    ? {
        ...held,
        claudeAgentTeamsSourceCommand: held.claudeAgentTeamsSourceCommand ?? held.command
      }
    : held
  return inCallerTabGroup(session, worktreeId, teamAware)
}

export function spawnCommand(
  store: RuntimeStore | null | undefined,
  opts: TerminalCreateOptions,
  agentTeams: { plan?: { command?: string } | null; sequencedStartupCommand?: string }
): string | undefined {
  const commandToSpawn = agentTeams.sequencedStartupCommand
    ? opts.command
    : (agentTeams.plan?.command ?? opts.command)
  return applyShellCommandWrapper(store?.getSettings?.().shellCommandWrapper, commandToSpawn)
}
