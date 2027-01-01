import { terminalPendingReason } from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'
import { searchAgentPickerSetups } from '../../../../../shared/agent-launch/picker/agent-launch-picker-search'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { AgentPickerSetupIdentity } from '../../agent/agent-launch-picker-drafts'
import {
  rowLabel,
  rowId,
  rowStatusLabel,
  entrySetupLabel
} from '../../agent/launch-menu/agent-menu-row-presentation'
import { getAgentCatalog, type AgentCatalogEntry } from '@/lib/agent-catalog/agent-catalog'
import type { NewTabAgentMenuRow } from '../../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import {
  agentPickerDefaultSurfaceReady,
  agentPickerLaunchDraftReady
} from '#shared/agent-launch/picker/agent-launch-picker-rows'
import { normalizeMatchQuery, tokenizeMatchValue } from './query-token-match'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import type { Translate } from '@/i18n/use-translate'
import type { ActiveOption } from './tab-create-entry-active-option'
import type { Bot, BotAgent } from '../../../../../shared/bot-types'

export type TabAgentLaunchOption = {
  agent: string
  aliases: readonly string[]
  label: string
  disabled?: boolean
  terminalWaiting?: boolean
  defaultSurfacePending?: boolean
  id?: string
  row?: NewTabAgentMenuRow
  setup?: AgentPickerDraft
  preset?: AgentPickerSetupIdentity
  pickerEntry?: AgentPickerEntry
  reason?: string
  /** In a bot's home: a side chat with that bot on `agent`, not a bare agent. */
  botChat?: { bot: Bot; agent: BotAgent }
}

/** Ids of a bot home's chat results; a pinned one that drops out keeps Enter from moving on. */
export const BOT_CHAT_OPTION_ID_PREFIX = 'bot-chat:'

function normalizeAgentAlias(value: string): string {
  return normalizeMatchQuery(value)
}

function compactAgentAlias(value: string): string {
  return normalizeAgentAlias(value).replace(/[\s_-]+/g, '')
}

function getCatalogEntry(agent: TuiAgent): AgentCatalogEntry | null {
  return getAgentCatalog().find((entry) => entry.id === agent) ?? null
}

export function buildTabAgentLaunchOptions(
  agents: readonly TuiAgent[],
  commandOverrides: Partial<Record<TuiAgent, string>> = {}
): TabAgentLaunchOption[] {
  return agents.map((agent) => {
    const entry = getCatalogEntry(agent)
    const label = entry?.label ?? agent
    const aliases = new Set<string>([
      normalizeAgentAlias(agent),
      normalizeAgentAlias(label),
      compactAgentAlias(agent),
      compactAgentAlias(label)
    ])
    const cmd = entry?.searchCmd ?? entry?.cmd
    if (cmd) {
      aliases.add(normalizeAgentAlias(cmd))
      aliases.add(compactAgentAlias(cmd))
    }
    for (const searchAlias of entry?.searchAliases ?? []) {
      aliases.add(normalizeAgentAlias(searchAlias))
      aliases.add(compactAgentAlias(searchAlias))
    }
    const commandOverride = commandOverrides[agent]?.trim()
    if (commandOverride) {
      aliases.add(normalizeAgentAlias(commandOverride))
      aliases.add(compactAgentAlias(commandOverride))
    }
    return {
      agent,
      aliases: [...aliases],
      label
    }
  })
}

export function buildTabAgentLaunchOptionsFromRows(
  rows: readonly NewTabAgentMenuRow[],
  commandOverrides: Partial<Record<TuiAgent, string>> = {},
  t?: Translate
): TabAgentLaunchOption[] {
  return rows.map((row) => {
    const base = isTuiAgent(row.agent)
      ? buildTabAgentLaunchOptions([row.agent], commandOverrides)[0]
      : undefined
    const label = rowLabel(row, t)
    const aliases = new Set<string>(base?.aliases ?? [])
    for (const token of [row.agent, label]) {
      const normalized = normalizeAgentAlias(token)
      const compact = compactAgentAlias(token)
      if (normalized) {
        aliases.add(normalized)
      }
      if (compact) {
        aliases.add(compact)
      }
    }
    return {
      ...base,
      agent: row.agent,
      aliases: [...aliases],
      label,
      disabled: row.kind === 'chat-unavailable',
      reason: rowStatusLabel(row, t),
      row,
      id: row.kind === 'terminal' ? `agent:${row.agent}` : rowId(row)
    }
  })
}

export function buildAgentPickerLaunchOptions(
  entries: readonly AgentPickerEntry[],
  commandOverrides: Partial<Record<TuiAgent, string>> = {},
  t?: Translate
): TabAgentLaunchOption[] {
  return entries.flatMap((entry) => {
    const row = entry.rows.find((row) =>
      entry.defaultSurface === 'chat'
        ? row.kind === 'chat'
        : row.kind === 'cli' || row.kind === 'terminal'
    )
    return row
      ? buildTabAgentLaunchOptionsFromRows([row], commandOverrides, t).map((option) => {
          const aliases = new Set(option.aliases)
          for (const alias of [entry.label, ...(entry.aliases ?? [])]) {
            aliases.add(normalizeAgentAlias(alias))
            aliases.add(compactAgentAlias(alias))
          }
          return {
            ...option,
            aliases: [...aliases],
            label: entry.label,
            pickerEntry: entry,
            defaultSurfacePending: !agentPickerDefaultSurfaceReady(entry)
          }
        })
      : []
  })
}

// Require exact aliases or token prefixes; substring hits would outrank files and hijack the omnibox.
function scoreAgentLaunchOption(
  normalizedQuery: string,
  compactQuery: string,
  option: TabAgentLaunchOption
): number {
  if (option.aliases.includes(normalizedQuery) || option.aliases.includes(compactQuery)) {
    return 1000
  }
  const candidateTokens = option.aliases.flatMap(tokenizeMatchValue)
  const queryTokens = tokenizeMatchValue(normalizedQuery)
  if (queryTokens.length === 0 || candidateTokens.length === 0) {
    return 0
  }
  let score = 0
  for (const queryToken of queryTokens) {
    let best = 0
    for (const candidateToken of candidateTokens) {
      if (candidateToken === queryToken) {
        best = Math.max(best, 3)
      } else if (queryToken.length >= 2 && candidateToken.startsWith(queryToken)) {
        // Require exact tokens below two characters to avoid accidental one-keystroke agent launches.
        best = Math.max(best, 2)
      }
    }
    if (best === 0) {
      return 0
    }
    score += best
  }
  return score
}

export function findMatchingTabAgentLaunchOptions(
  query: string,
  agents: readonly TabAgentLaunchOption[]
): TabAgentLaunchOption[] {
  const normalizedQuery = normalizeMatchQuery(query)
  if (!normalizedQuery) {
    return []
  }
  const compactQuery = compactAgentAlias(query)
  return (
    agents
      .map((option, index) => ({
        index,
        option,
        score: scoreAgentLaunchOption(normalizedQuery, compactQuery, option)
      }))
      .filter((entry) => entry.score > 0)
      // Why: the first match takes Enter, so a row that can't launch never outranks one that can.
      .sort(
        (left, right) =>
          Number(tabAgentLaunchOptionDisabled(left.option)) -
            Number(tabAgentLaunchOptionDisabled(right.option)) ||
          right.score - left.score ||
          left.index - right.index
      )
      .map((entry) => entry.option)
  )
}

export function matchingAgentPickerLaunchOptions(
  entries: readonly AgentPickerEntry[],
  query: string
): TabAgentLaunchOption[] {
  return searchAgentPickerSetups(entries, query, { directOnly: true }).map((setup) => {
    const surface = setup.entry.defaultSurface
    return {
      agent: setup.entry.agent,
      label: setup.label,
      aliases: [],
      id: `setup:${setup.entry.agent}:${setup.model.id}:${setup.choices.options?.effort ?? ''}:${surface}`,
      row:
        surface === 'chat'
          ? {
              agent: setup.entry.agent,
              kind: 'chat',
              executionHostId: setup.entry.rows[0]?.executionHostId
            }
          : {
              agent: setup.entry.agent,
              kind: 'cli',
              executionHostId: setup.entry.rows[0]?.executionHostId
            },
      ...(surface === 'chat' ? { reason: entrySetupLabel(setup.entry) } : {}),
      preset: { model: setup.model.id, effort: setup.choices.options?.effort },
      setup: { agent: setup.entry.agent, surface, choices: setup.choices },
      pickerEntry: setup.entry,
      defaultSurfacePending: !agentPickerDefaultSurfaceReady(setup.entry)
    }
  })
}

export function configuredAgentPickerLaunchOption(
  option: TabAgentLaunchOption,
  draft: AgentPickerDraft,
  terminalPending?: boolean
): TabAgentLaunchOption {
  return terminalReadyOption(
    {
      ...option,
      defaultSurfacePending: option.pickerEntry
        ? !agentPickerLaunchDraftReady(option.pickerEntry, draft)
        : false,
      row:
        draft.surface === 'chat'
          ? {
              agent: draft.agent,
              kind: 'chat',
              executionHostId: option.row?.executionHostId
            }
          : {
              agent: draft.agent,
              kind: 'cli',
              executionHostId: option.row?.executionHostId
            },
      setup: draft
    },
    terminalPending
  )
}

/** The omnibox result a setup panel launches, configured from its draft. */
export function agentResultSetupOption(
  option: Extract<ActiveOption, { kind: 'agent' }>,
  draft: AgentPickerDraft,
  terminalPending: boolean | undefined
): ActiveOption {
  return {
    kind: 'agent',
    option: configuredAgentPickerLaunchOption(option.option, draft, terminalPending)
  }
}

function terminalReadyOption(
  option: TabAgentLaunchOption,
  terminalPending: boolean | undefined
): TabAgentLaunchOption {
  return { ...option, terminalWaiting: Boolean(terminalPendingReason(terminalPending, option.row)) }
}

export function tabAgentLaunchOptionDisabled(option: TabAgentLaunchOption): boolean {
  return Boolean(option.disabled || option.terminalWaiting || option.defaultSurfacePending)
}

/** The agent options a query lists; each one's surface waits the same way while the host connects. */
export function matchingAgentLaunchOptions(
  entries: readonly AgentPickerEntry[] | undefined,
  options: readonly TabAgentLaunchOption[],
  query: string,
  terminalPending: boolean | undefined
): TabAgentLaunchOption[] {
  const ready = (option: TabAgentLaunchOption) => terminalReadyOption(option, terminalPending)
  // Readiness applies before ranking, so a waiting terminal never outranks a usable chat.
  return [
    ...findMatchingTabAgentLaunchOptions(query, options.map(ready)),
    ...matchingAgentPickerLaunchOptions(entries ?? [], query).map(ready)
  ].sort(
    (left, right) =>
      Number(tabAgentLaunchOptionDisabled(left)) - Number(tabAgentLaunchOptionDisabled(right))
  )
}
