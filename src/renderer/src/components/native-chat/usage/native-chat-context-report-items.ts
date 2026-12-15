import type { useTranslate } from '@/i18n/use-translate'
import type { AgentSessionContextItem } from '../../../../../shared/agent-session/conversation-context/agent-session-context-details'

export type ContextItemGroup = {
  name: string | undefined
  tokens: number
  items: AgentSessionContextItem[]
}

/** Groups with their own totals, largest first; items without one stay together, last. */
export function groupContextItems(items: readonly AgentSessionContextItem[]): ContextItemGroup[] {
  const groups = new Map<string | undefined, ContextItemGroup>()
  for (const item of items) {
    const group = groups.get(item.group) ?? { name: item.group, tokens: 0, items: [] }
    group.tokens += item.tokens
    group.items.push(item)
    groups.set(item.group, group)
  }
  return [...groups.values()].sort(
    (left, right) =>
      Number(left.name === undefined) - Number(right.name === undefined) ||
      right.tokens - left.tokens
  )
}

/** Claude's setting scopes in words; a plugin's name, or a scope this build doesn't know, as is. */
export function contextItemSourceLabel(source: string, t: ReturnType<typeof useTranslate>): string {
  switch (source) {
    case 'userSettings':
    case 'User':
      return t('components.native-chat.contextReport.source.user', 'User')
    case 'projectSettings':
    case 'Project':
      return t('components.native-chat.contextReport.source.project', 'Project')
    case 'localSettings':
    case 'Local':
      return t('components.native-chat.contextReport.source.local', 'Local')
    case 'policySettings':
    case 'Managed':
      return t('components.native-chat.contextReport.source.managed', 'Managed')
    case 'plugin':
      return t('components.native-chat.contextReport.source.plugin', 'Plugin')
    case 'built-in':
      return t('components.native-chat.contextReport.source.builtIn', 'Built-in')
    case 'syncedSkills':
      return t('components.native-chat.contextReport.source.synced', 'Synced')
    default:
      return source
  }
}
