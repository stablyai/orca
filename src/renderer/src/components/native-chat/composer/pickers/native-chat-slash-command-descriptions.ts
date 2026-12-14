import { translate } from '@/i18n/i18n'
import { stripUnsafeDisplayCharacters } from '../../../../../../shared/text/display-text-safety'
import { sliceAtCodeUnitLimit } from '../../../../../../shared/text/surrogate-safe-text-slice'
import { AGENT_SLASH_COMMAND_DESCRIPTIONS } from './native-chat-agent-slash-command-descriptions'
import { ANTIGRAVITY_BUILTIN_SKILL_DESCRIPTIONS } from './native-chat-antigravity-skill-descriptions'
import { ANTIGRAVITY_SLASH_COMMAND_DESCRIPTIONS } from './native-chat-antigravity-slash-command-descriptions'
import { CODEX_SLASH_COMMAND_DESCRIPTIONS } from './native-chat-codex-slash-command-descriptions'
import { COPILOT_SLASH_COMMAND_DESCRIPTIONS } from './native-chat-copilot-slash-command-descriptions'
import { OMP_LIVE_SLASH_COMMAND_DESCRIPTIONS } from './native-chat-omp-live-slash-command-descriptions'
import { OMP_SLASH_COMMAND_DESCRIPTIONS } from './native-chat-omp-slash-command-descriptions'
import { OPENCODE_SLASH_COMMAND_DESCRIPTIONS } from './native-chat-opencode-slash-command-descriptions'
import { ORCA_BUILTIN_SKILL_DESCRIPTIONS } from './native-chat-orca-skill-descriptions'

export type SlashCommandDescriptionTranslate = (key: string, fallback: string) => string

/** Command or skill name -> English description -> localized copy thunk. */
export type SlashCommandDescriptionCopy = Record<
  string,
  Record<string, (t: SlashCommandDescriptionTranslate) => string>
>

const SHARED_SLASH_COMMAND_DESCRIPTIONS: SlashCommandDescriptionCopy = {
  clear: {
    'Clear the conversation': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.clearConversation',
        'Clear the conversation'
      ),
    'Clear conversation history': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.clearHistory',
        'Clear conversation history'
      ),
    'Clear conversation context': (t) =>
      t('components.native-chat.composer.clearDescription', 'Clear conversation context')
  },
  help: {
    'Show available commands': (t) =>
      t('components.native-chat.slashCommandDescriptions.help', 'Show available commands')
  },
  compact: {
    'Summarize and compact the conversation': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.compactSummarize',
        'Summarize and compact the conversation'
      ),
    'Compact conversation context': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.compactContext',
        'Compact conversation context'
      )
  },
  init: {
    'Initialize a CLAUDE.md': (t) =>
      t('components.native-chat.slashCommandDescriptions.initClaude', 'Initialize a CLAUDE.md')
  },
  review: {
    'Review the current changes': (t) =>
      t('components.native-chat.slashCommandDescriptions.review', 'Review the current changes')
  },
  context: {
    'Show context usage': (t) =>
      t('components.native-chat.slashCommandDescriptions.contextUsage', 'Show context usage')
  },
  model: {
    'Choose the model': (t) =>
      t('components.native-chat.slashCommandDescriptions.model', 'Choose the model')
  },
  effort: {
    'Choose reasoning effort': (t) =>
      t('components.native-chat.slashCommandDescriptions.effort', 'Choose reasoning effort')
  },
  mcp: {
    'Manage MCP servers': (t) =>
      t('components.native-chat.slashCommandDescriptions.mcpManage', 'Manage MCP servers')
  },
  config: {
    'Open settings in Terminal': (t) =>
      t('components.native-chat.slashCommandDescriptions.settings', 'Open settings in Terminal')
  },
  rename: {
    'Rename the current session': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.renameCurrentSession',
        'Rename the current session'
      )
  }
}

const SLASH_COMMAND_DESCRIPTION_TABLES = [
  SHARED_SLASH_COMMAND_DESCRIPTIONS,
  ANTIGRAVITY_SLASH_COMMAND_DESCRIPTIONS,
  CODEX_SLASH_COMMAND_DESCRIPTIONS,
  COPILOT_SLASH_COMMAND_DESCRIPTIONS,
  OMP_SLASH_COMMAND_DESCRIPTIONS,
  OMP_LIVE_SLASH_COMMAND_DESCRIPTIONS,
  OPENCODE_SLASH_COMMAND_DESCRIPTIONS,
  AGENT_SLASH_COMMAND_DESCRIPTIONS,
  ORCA_BUILTIN_SKILL_DESCRIPTIONS,
  ANTIGRAVITY_BUILTIN_SKILL_DESCRIPTIONS
]

const BUILTIN_SKILL_DESCRIPTION_TABLES = [
  ORCA_BUILTIN_SKILL_DESCRIPTIONS,
  ANTIGRAVITY_BUILTIN_SKILL_DESCRIPTIONS
]

const PICKER_DESCRIPTION_TRUNCATION_LIMIT = 240

function lookupLocalizedDescription(
  tables: readonly SlashCommandDescriptionCopy[],
  name: string,
  description: string,
  t: SlashCommandDescriptionTranslate
): string {
  for (const table of tables) {
    const byDescription = Object.hasOwn(table, name) ? table[name] : undefined
    if (!byDescription) {
      continue
    }
    if (Object.hasOwn(byDescription, description)) {
      return byDescription[description](t)
    }
    // Picker item construction pre-slices descriptions at 240 UTF-16 code units.
    if (description.length >= PICKER_DESCRIPTION_TRUNCATION_LIMIT - 1) {
      for (const [english, getCopy] of Object.entries(byDescription)) {
        if (
          english.length > PICKER_DESCRIPTION_TRUNCATION_LIMIT &&
          sliceAtCodeUnitLimit(
            stripUnsafeDisplayCharacters(english),
            PICKER_DESCRIPTION_TRUNCATION_LIMIT
          ) === description
        ) {
          return getCopy(t)
        }
      }
    }
  }
  return description
}

/** Localize curated descriptions by command name; agent-reported or older-host text passes through. */
export function localizeSlashCommandDescription(
  name: string,
  description: string | undefined,
  t: SlashCommandDescriptionTranslate = translate
): string | undefined {
  if (!description) {
    return description
  }
  return lookupLocalizedDescription(SLASH_COMMAND_DESCRIPTION_TABLES, name, description, t)
}

export function localizeBuiltinSkillDescription(
  name: string,
  description: string | null | undefined,
  t: SlashCommandDescriptionTranslate = translate
): string | null | undefined {
  if (!description) {
    return description
  }
  const normalizedName = name.startsWith('skill:') ? name.slice('skill:'.length) : name
  return lookupLocalizedDescription(
    BUILTIN_SKILL_DESCRIPTION_TABLES,
    normalizedName,
    description,
    t
  )
}
