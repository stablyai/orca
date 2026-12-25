import type { TerminalQuickCommand } from '../../../../src/shared/terminal/quick-commands/terminal-quick-command-types'
import type { TuiAgent } from '../../../../src/shared/agent-launch/catalog/tui-agent'
import {
  isTerminalAgentQuickCommand,
  supportsTerminalAgentQuickCommand
} from '../../../../src/shared/terminal/quick-commands/terminal-quick-commands'
import {
  joinStartupCommandLines,
  multilineStartupCommandForHost
} from '../../../../src/shared/shell/launch/startup-command-submission'
import {
  TERMINAL_QUICK_COMMAND_MULTILINE_RUNTIME_CAPABILITY,
  TERMINAL_QUICK_COMMANDS_RUNTIME_CAPABILITY
} from '../../../../src/shared/terminal/quick-commands/terminal-quick-command-capabilities'
import { TUI_AGENT_DISPLAY_NAMES as MOBILE_TUI_AGENT_LABELS } from '../../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import { sliceAtCodeUnitLimit } from '../../../../src/shared/text/surrogate-safe-text-slice'
import { translate } from '../../i18n/mobile-i18n'

// Reuse the pure desktop command logic; renderer-only labels and native truncation stay here.

const MAX_QUICK_COMMAND_DISPLAY_PREVIEW_LENGTH = 240

export function supportsMobileQuickCommands(capabilities: readonly string[] | undefined): boolean {
  return capabilities?.includes(TERMINAL_QUICK_COMMANDS_RUNTIME_CAPABILITY) === true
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
  command: TerminalQuickCommand,
  hostPlatform?: NodeJS.Platform,
  hostCapabilities?: readonly string[]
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
          // A typed line break would run the lines of an insert-only command.
          initialPrompt: joinStartupCommandLines(command.command),
          enter: false,
          successToast: translate('session.quickCommandLaunch.inserted', '{{label}} inserted', {
            label:
              command.label.trim() ||
              translate('session.quickCommandLaunch.defaultLabel', 'Quick command')
          })
        }
      }
    : {
        // Raw agent-looking commands must not bypass slow native/WSL/SSH startup.
        options: {
          startupCommand: multilineStartupCommandForHost(
            command.command,
            hostCapabilities?.includes(TERMINAL_QUICK_COMMAND_MULTILINE_RUNTIME_CAPABILITY)
              ? hostPlatform
              : undefined
          ),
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
