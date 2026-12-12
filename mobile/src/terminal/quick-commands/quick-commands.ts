import type { TerminalQuickCommand } from '../../../../src/shared/terminal/quick-commands/terminal-quick-command-types'
import type { TuiAgent } from '../../../../src/shared/agent-launch/catalog/tui-agent'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import {
  terminalQuickCommandMatchesWorkspaceProject,
  type TerminalQuickCommandProjectSetup
} from '../../../../src/shared/terminal/quick-commands/terminal-quick-command-project-scope'
import {
  flattenTerminalQuickCommand,
  getTerminalQuickCommandScope,
  isTerminalAgentQuickCommand,
  supportsTerminalAgentQuickCommand
} from '../../../../src/shared/terminal/quick-commands/terminal-quick-commands'
import { TERMINAL_QUICK_COMMANDS_RUNTIME_CAPABILITY } from '../../../../src/shared/terminal/quick-commands/terminal-quick-command-capabilities'
import { TUI_AGENT_DISPLAY_NAMES as MOBILE_TUI_AGENT_LABELS } from '../../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import { sliceAtCodeUnitLimit } from '../../../../src/shared/text/surrogate-safe-text-slice'
import { translate } from '../../i18n/mobile-i18n'

// Reuse the pure desktop command logic; renderer-only labels and native truncation stay here.

const MAX_QUICK_COMMAND_DISPLAY_PREVIEW_LENGTH = 240

export function supportsMobileQuickCommands(capabilities: readonly string[] | undefined): boolean {
  return capabilities?.includes(TERMINAL_QUICK_COMMANDS_RUNTIME_CAPABILITY) === true
}

export type QuickCommandWorkspace = {
  repoId: string | null
  executionHostId: string | null
  projectSetups: readonly TerminalQuickCommandProjectSetup[]
}

export function quickCommandsForWorkspace<T extends TerminalQuickCommand>(
  commands: readonly T[],
  { repoId, executionHostId, projectSetups }: QuickCommandWorkspace
): { repo: T[]; global: T[] } {
  const targetHostId = normalizeExecutionHostId(executionHostId) ?? LOCAL_EXECUTION_HOST_ID
  const matching = commands.filter((command) =>
    terminalQuickCommandMatchesWorkspaceProject(command, {
      commandHostId: LOCAL_EXECUTION_HOST_ID,
      projectHostSetups: projectSetups,
      targetHostId,
      targetRepoId: repoId
    })
  )
  return {
    repo: matching.filter((command) => getTerminalQuickCommandScope(command).type === 'repo'),
    global: matching.filter((command) => getTerminalQuickCommandScope(command).type !== 'repo')
  }
}

export type MobileQuickCommandLaunch = {
  agent?: TuiAgent
  options: {
    agentPrompt?: string
    startupCommand?: string
    startupCommandDelivery?: 'shell-ready'
    initialPrompt?: string
    enter?: boolean
    successToast?: string
  }
}

export function buildMobileQuickCommandLaunch(
  command: TerminalQuickCommand
): MobileQuickCommandLaunch | null {
  if (isTerminalAgentQuickCommand(command)) {
    if (!command.prompt.trim() || !supportsTerminalAgentQuickCommand(command.agent)) {
      return null
    }
    return { agent: command.agent, options: { agentPrompt: command.prompt } }
  }
  if (!command.command.trim()) {
    return null
  }
  return command.appendEnter === false
    ? {
        options: {
          initialPrompt: command.command,
          enter: false,
          successToast: translate('session.quickCommandLaunch.inserted', '{{label}} inserted', {
            label:
              command.label.trim() ||
              translate('session.quickCommandLaunch.defaultLabel', 'Quick command')
          })
        }
      }
    : {
        // Raw agent-looking commands must not bypass slow native/WSL/SSH startup; flatten multiline commands identically to desktop.
        options: {
          startupCommand: flattenTerminalQuickCommand(command).command,
          startupCommandDelivery: 'shell-ready'
        }
      }
}

export function getQuickCommandAgentLabel(agent: TuiAgent): string {
  return MOBILE_TUI_AGENT_LABELS[agent] ?? agent
}

export function getQuickCommandPreview(command: TerminalQuickCommand): string {
  if (isTerminalAgentQuickCommand(command)) {
    return `${getQuickCommandAgentLabel(command.agent)}: ${command.prompt}`
  }
  return command.command
}

export function getQuickCommandDisplayPreview(command: TerminalQuickCommand): string {
  const preview = getQuickCommandPreview(command)
  if (preview.length <= MAX_QUICK_COMMAND_DISPLAY_PREVIEW_LENGTH) {
    return preview
  }
  // Bound native row layout for long prompts while preserving full bodies for search, editing and launch.
  return `${sliceAtCodeUnitLimit(preview, MAX_QUICK_COMMAND_DISPLAY_PREVIEW_LENGTH - 1)}…`
}
