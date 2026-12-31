import {
  isAgentSessionConversationCommand,
  type AgentSessionConversationCommand
} from '../../../../../../src/shared/agent-session/conversation-context/agent-session-conversation-command'
import { STRUCTURED_AGENT_SESSION_SLASH_COMMANDS } from '../../../../../../src/shared/agent-session/view/structured-agent-session-slash-menu'
import { localizeAntigravitySlashCommandDescription } from '../../../../../../src/shared/native-chat/input/commands/antigravity-slash-command-descriptions'
import { localizeClaudeSlashCommandDescription } from '../../../../../../src/shared/native-chat/input/commands/claude-slash-command-descriptions'
import type {
  NativeChatSessionSkill,
  SlashCommandSuggestion
} from '../../../../../../src/shared/native-chat/input/commands/native-chat-slash-commands'
import type { Translate } from '../../../../i18n/mobile-i18n'

type DescriptionCopy = Record<string, Record<string, (t: Translate) => string>>

// Why: the shared structured menu ships English; keys match desktop's slash-description tables.
const STRUCTURED_SLASH_COMMAND_DESCRIPTIONS: DescriptionCopy = {
  new: {
    'Start a new chat': (t) =>
      t('components.native-chat.slashCommandDescriptions.newChat', 'Start a new chat')
  },
  clear: {
    'Clear conversation context': (t) =>
      t('components.native-chat.composer.clearDescription', 'Clear conversation context')
  },
  compact: {
    'Compact conversation context': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.compactContext',
        'Compact conversation context'
      )
  },
  mcp: {
    'Manage MCP servers': (t) =>
      t('components.native-chat.slashCommandDescriptions.mcpManage', 'Manage MCP servers')
  },
  model: {
    'Choose the model': (t) =>
      t('components.native-chat.slashCommandDescriptions.model', 'Choose the model')
  },
  effort: {
    'Choose reasoning effort': (t) =>
      t('components.native-chat.slashCommandDescriptions.effort', 'Choose reasoning effort')
  },
  plan: {
    'Switch to Plan mode': (t) =>
      t('components.native-chat.slashCommandDescriptions.planSwitch', 'Switch to Plan mode')
  },
  default: {
    'Switch to Build mode': (t) =>
      t('components.native-chat.slashCommandDescriptions.buildSwitch', 'Switch to Build mode')
  }
}

/** Localize host-owned rows and known Antigravity/Claude built-in descriptions by name and exact English; other agent-reported text passes through. */
export function localizeMobileStructuredSlashCommands(
  commands: readonly SlashCommandSuggestion[],
  t: Translate,
  conversationCommands: readonly AgentSessionConversationCommand[] | undefined,
  agent: string
): readonly SlashCommandSuggestion[] {
  // Rows keep their identity unless translated; an untouched list is returned as is.
  let localized: SlashCommandSuggestion[] | null = null
  for (const [index, command] of commands.entries()) {
    const description = command.description
    if (!description) {
      continue
    }
    const hostOwned =
      command.orcaOwned ||
      STRUCTURED_AGENT_SESSION_SLASH_COMMANDS.some(({ name }) => name === command.name) ||
      (isAgentSessionConversationCommand(command.name) &&
        conversationCommands?.includes(command.name) === true)
    let nextDescription: string | undefined
    if (hostOwned) {
      const byDescription = Object.hasOwn(STRUCTURED_SLASH_COMMAND_DESCRIPTIONS, command.name)
        ? STRUCTURED_SLASH_COMMAND_DESCRIPTIONS[command.name]
        : undefined
      if (byDescription && Object.hasOwn(byDescription, description)) {
        nextDescription = byDescription[description](t)
      }
    } else if (agent === 'antigravity' && !command.kindUnspecified) {
      nextDescription = localizeAntigravitySlashCommandDescription(command.name, description, t)
    } else if (
      (agent === 'claude' || agent === 'openclaude') &&
      (command.builtin === true || !command.kindUnspecified)
    ) {
      nextDescription = localizeClaudeSlashCommandDescription(command.name, description, t)
    }
    if (nextDescription === undefined) {
      continue
    }
    localized ??= [...commands]
    localized[index] = { ...command, description: nextDescription }
  }
  return localized ?? commands
}

/** Localize known Claude built-in skill descriptions by name and exact English; other skills pass through. */
export function localizeMobileStructuredSessionSkills(
  skills: readonly NativeChatSessionSkill[],
  t: Translate,
  agent: string
): readonly NativeChatSessionSkill[] {
  if (agent !== 'claude' && agent !== 'openclaude') {
    return skills
  }
  let localized: NativeChatSessionSkill[] | null = null
  for (const [index, skill] of skills.entries()) {
    const nextDescription = localizeClaudeSlashCommandDescription(skill.name, skill.description, t)
    if (nextDescription === undefined) {
      continue
    }
    localized ??= [...skills]
    localized[index] = { ...skill, description: nextDescription }
  }
  return localized ?? skills
}
