import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { localizeAntigravitySlashCommandDescription } from '../../../../../../shared/native-chat/input/commands/antigravity-slash-command-descriptions'
import { stripUnsafeDisplayCharacters } from '../../../../../../shared/text/display-text-safety'
import { sliceAtCodeUnitLimit } from '../../../../../../shared/text/surrogate-safe-text-slice'
import { CODEX_SLASH_COMMAND_DESCRIPTIONS } from './native-chat-codex-slash-command-descriptions'
import {
  BUNDLED_SKILL_DESCRIPTIONS,
  LIVE_SLASH_COMMAND_DESCRIPTIONS
} from './native-chat-description-catalog'
import { OMP_SLASH_COMMAND_DESCRIPTIONS } from './native-chat-omp-slash-command-descriptions'
import { OPENCODE_SLASH_COMMAND_DESCRIPTIONS } from './native-chat-opencode-slash-command-descriptions'

/** Command or built-in skill name -> curated English description -> localized copy. */
export type SlashCommandDescriptionCopy = Record<string, Record<string, (t: Translate) => string>>

export type TruncatedDescriptionCollision = {
  readonly name: string
  readonly truncated: string
  readonly first: string
  readonly second: string
}

// Matches the 240-code-unit sanitizer in native-chat-picker-items.ts and native-chat-reported-skill.ts.
export const PICKER_DESCRIPTION_MAX_CODE_UNITS = 240
const SKILL_NAME_PREFIX = 'skill:'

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
  rc: {
    'Short for /remote-control': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.remoteControlAlias',
        'Short for /remote-control'
      )
  },
  'remote-control': {
    'Connect or disconnect Remote Control': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.remoteControlToggle',
        'Connect or disconnect Remote Control'
      )
  }
}

export const SLASH_COMMAND_DESCRIPTION_TABLES: readonly SlashCommandDescriptionCopy[] = [
  SHARED_SLASH_COMMAND_DESCRIPTIONS,
  CODEX_SLASH_COMMAND_DESCRIPTIONS,
  OMP_SLASH_COMMAND_DESCRIPTIONS,
  OPENCODE_SLASH_COMMAND_DESCRIPTIONS,
  LIVE_SLASH_COMMAND_DESCRIPTIONS
]

/** Built-in skill descriptions searched by skill rows and command-row fallbacks. */
export const BUILTIN_SKILL_DESCRIPTION_TABLES: readonly SlashCommandDescriptionCopy[] = [
  BUNDLED_SKILL_DESCRIPTIONS
]

type DescriptionResolver = (t: Translate) => string

type DescriptionIndex = {
  readonly exact: Map<string, Map<string, DescriptionResolver>>
  /** Null marks an ambiguous truncated prefix shared by distinct entries for the same name. */
  readonly truncated: Map<string, Map<string, DescriptionResolver | null>>
  readonly collisions: readonly TruncatedDescriptionCollision[]
}

const indexCache = new WeakMap<readonly SlashCommandDescriptionCopy[], DescriptionIndex>()

function getOrCreateMap<V>(parent: Map<string, Map<string, V>>, key: string): Map<string, V> {
  let child = parent.get(key)
  if (!child) {
    child = new Map()
    parent.set(key, child)
  }
  return child
}

function sanitizePickerDescription(value: string): string {
  return sliceAtCodeUnitLimit(
    stripUnsafeDisplayCharacters(value),
    PICKER_DESCRIPTION_MAX_CODE_UNITS
  )
}

function normalizeBuiltinSkillName(name: string): string {
  return name.startsWith(SKILL_NAME_PREFIX) ? name.slice(SKILL_NAME_PREFIX.length) : name
}

function buildDescriptionIndex(tables: readonly SlashCommandDescriptionCopy[]): DescriptionIndex {
  const exact = new Map<string, Map<string, DescriptionResolver>>()
  const truncated = new Map<string, Map<string, DescriptionResolver | null>>()
  const sanitizedOwners = new Map<string, Map<string, string>>()
  const collisions: TruncatedDescriptionCollision[] = []

  for (const table of tables) {
    for (const [name, entries] of Object.entries(table)) {
      const exactForName = getOrCreateMap(exact, name)
      const ownersForName = getOrCreateMap(sanitizedOwners, name)
      for (const [english, resolve] of Object.entries(entries)) {
        if (exactForName.has(english)) {
          continue
        }
        exactForName.set(english, resolve)
        const sanitized = sanitizePickerDescription(english)
        const existingOwner = ownersForName.get(sanitized)
        if (existingOwner !== undefined) {
          collisions.push({ name, truncated: sanitized, first: existingOwner, second: english })
          getOrCreateMap(truncated, name).set(sanitized, null)
          continue
        }
        ownersForName.set(sanitized, english)
        if (sanitized !== english) {
          getOrCreateMap(truncated, name).set(sanitized, resolve)
        }
      }
    }
  }

  return { exact, truncated, collisions }
}

function getDescriptionIndex(tables: readonly SlashCommandDescriptionCopy[]): DescriptionIndex {
  let index = indexCache.get(tables)
  if (!index) {
    index = buildDescriptionIndex(tables)
    indexCache.set(tables, index)
  }
  return index
}

/** Reports entries under the same name whose descriptions collide after 240-code-unit sanitization. */
export function findTruncatedDescriptionCollisions(
  tables: readonly SlashCommandDescriptionCopy[]
): readonly TruncatedDescriptionCollision[] {
  return getDescriptionIndex(tables).collisions
}

export function lookupLocalizedDescription(
  name: string,
  description: string,
  tables: readonly SlashCommandDescriptionCopy[],
  t: Translate = translate
): string | undefined {
  const index = getDescriptionIndex(tables)
  const exactMatch = index.exact.get(name)?.get(description)
  if (exactMatch) {
    return exactMatch(t)
  }
  if (index.truncated.size === 0) {
    return undefined
  }
  const truncatedMatch = index.truncated.get(name)?.get(description)
  return truncatedMatch ? truncatedMatch(t) : undefined
}

/** Localize curated and built-in Antigravity descriptions by command name; falls back to built-in skills reported as commands. */
export function localizeSlashCommandDescription(
  name: string,
  description: string | undefined,
  t: Translate = translate,
  builtinSkillTables: readonly SlashCommandDescriptionCopy[] = BUILTIN_SKILL_DESCRIPTION_TABLES
): string | undefined {
  if (!description) {
    return description
  }
  return (
    lookupLocalizedDescription(name, description, SLASH_COMMAND_DESCRIPTION_TABLES, t) ??
    localizeAntigravitySlashCommandDescription(name, description, t) ??
    lookupLocalizedDescription(
      normalizeBuiltinSkillName(name),
      description,
      builtinSkillTables,
      t
    ) ??
    description
  )
}

/** Localize curated built-in skill descriptions, normalizing an optional `skill:` prefix. */
export function localizeBuiltinSkillDescription(
  name: string,
  description: string | null | undefined,
  t: Translate = translate,
  tables: readonly SlashCommandDescriptionCopy[] = BUILTIN_SKILL_DESCRIPTION_TABLES
): string | null | undefined {
  if (!description) {
    return description
  }
  return (
    lookupLocalizedDescription(normalizeBuiltinSkillName(name), description, tables, t) ??
    description
  )
}
