import { Terminal } from 'lucide-react'
import {
  preferredAcpRegistryDistribution,
  type AcpRegistryCatalogEntry
} from '#shared/acp/acp-registry-types'
import { formatCustomAcpArgsText, type CustomAcpAgentConfig } from '#shared/acp/custom-acp-agents'
import {
  BotAppCaption,
  BotAppGrid,
  BotAppLogo,
  BotAppRow,
  BotAppRowButton
} from '@/components/bots/apps/BotAppRow'
import { ManageButton } from '@/components/bots/apps/BotAppsRows'
import type { AppsView } from '@/components/bots/apps/BotAppsChips'
import { matchesAppQuery } from '@/components/bots/apps/bot-app-catalog'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { AcpRegistryAgentMark } from './AcpRegistryAgentMark'

export type AcpRegistryFilterCategory = 'binary' | 'npx' | 'uvx' | 'builtin'
export type AcpRegistryCatalogView = AppsView<AcpRegistryFilterCategory>

export const ACP_REGISTRY_FILTER_CATEGORIES: readonly AcpRegistryFilterCategory[] = [
  'binary',
  'npx',
  'uvx',
  'builtin'
]

export function acpRegistryCategoryName(category: AcpRegistryFilterCategory, t: Translate): string {
  switch (category) {
    case 'binary':
      return t('settings.chat.acpRegistry.chipBinary', 'Managed binary')
    case 'npx':
      return t('settings.chat.acpRegistry.chipNpx', 'npx')
    case 'uvx':
      return t('settings.chat.acpRegistry.chipUvx', 'uvx')
    case 'builtin':
      return t('settings.chat.acpRegistry.chipBuiltIn', 'Built in')
  }
}

export function AcpRegistryCatalogList({
  view,
  query,
  entries,
  configuredAgents,
  onSelectEntry,
  onCustom,
  onManage,
  noMatch
}: {
  view: AcpRegistryCatalogView
  query: string
  entries: readonly AcpRegistryCatalogEntry[]
  configuredAgents: readonly CustomAcpAgentConfig[]
  onSelectEntry: (entry: AcpRegistryCatalogEntry) => void
  onCustom: () => void
  onManage: (agent: CustomAcpAgentConfig) => void
  noMatch: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()

  const customName = t('settings.chat.acpRegistry.customTitle', 'Custom agent')
  const customLine = t(
    'settings.chat.acpRegistry.customLine',
    'Any local stdio ACP executable, command, or script'
  )
  const customRow = (
    <BotAppRow
      key="custom"
      logo={<BotAppLogo plain icon={<Terminal className="size-5" />} size="catalog" />}
      name={customName}
      line={customLine}
      action={<BotAppRowButton onClick={onCustom}>{t('bots.apps.add', 'Add')}</BotAppRowButton>}
    />
  )

  const renderSection = (title: string, rows: React.ReactNode[]): React.JSX.Element =>
    rows.length === 0 ? (
      <>{noMatch}</>
    ) : (
      <section aria-label={title}>
        <BotAppCaption title={title} count={rows.length} />
        <BotAppGrid>{rows}</BotAppGrid>
      </section>
    )

  if (view === 'mine') {
    const mine = configuredAgents.filter((agent) =>
      matchesAppQuery(query, agent.name, `${agent.command} ${formatCustomAcpArgsText(agent.args)}`)
    )
    return renderSection(
      t('bots.apps.addedCaption', 'Added'),
      mine.map((agent) => (
        <BotAppRow
          key={agent.id}
          logo={<AcpRegistryAgentMark name={agent.name} icon={agent.registry?.icon} />}
          added
          name={agent.name}
          tag={agent.registry ? `v${agent.registry.version}` : undefined}
          line={[agent.command, formatCustomAcpArgsText(agent.args)].filter(Boolean).join(' ')}
          action={<ManageButton name={agent.name} onClick={() => onManage(agent)} />}
        />
      ))
    )
  }

  if (view === 'custom') {
    return renderSection(
      t('bots.apps.custom.name', 'Custom'),
      matchesAppQuery(query, customName, customLine) ? [customRow] : []
    )
  }

  const entryRow = (entry: AcpRegistryCatalogEntry): React.JSX.Element => {
    const installed = configuredAgents.find((agent) => agent.registry?.id === entry.id)
    const dist = preferredAcpRegistryDistribution(entry)
    const tag = entry.builtInAgent
      ? t('settings.chat.acpRegistry.tagBuiltIn', 'Built in')
      : dist === 'binary'
        ? t('settings.chat.acpRegistry.tagBinary', 'binary')
        : (dist ?? undefined)

    return (
      <BotAppRow
        key={entry.id}
        logo={<AcpRegistryAgentMark name={entry.name} icon={entry.icon} />}
        added={Boolean(installed || entry.builtInAgent)}
        name={entry.name}
        tag={tag}
        line={entry.description || entry.id}
        action={
          entry.builtInAgent ? (
            <BotAppRowButton variant="ghost" disabled>
              {t('settings.chat.acpRegistry.tagBuiltIn', 'Built in')}
            </BotAppRowButton>
          ) : installed ? (
            <ManageButton name={entry.name} onClick={() => onManage(installed)} />
          ) : (
            <BotAppRowButton onClick={() => onSelectEntry(entry)}>
              {t('bots.apps.add', 'Add')}
            </BotAppRowButton>
          )
        }
      />
    )
  }

  const matchesCategory = (entry: AcpRegistryCatalogEntry): boolean => {
    if (view === 'builtin') {
      return Boolean(entry.builtInAgent)
    }
    if (entry.builtInAgent) {
      return false
    }
    if (view === 'all') {
      return true
    }
    return (
      (view === 'binary' && Boolean(entry.binary)) ||
      (view === 'npx' && Boolean(entry.npx)) ||
      (view === 'uvx' && Boolean(entry.uvx))
    )
  }

  const filtered = entries.filter(
    (entry) =>
      matchesCategory(entry) &&
      matchesAppQuery(query, entry.name, `${entry.id} ${entry.description}`)
  )
  const rows = filtered.map(entryRow)
  const caption =
    view === 'builtin'
      ? t('settings.chat.acpRegistry.captionBuiltIn', 'Built in to Orca')
      : t('settings.chat.acpRegistry.captionRegistry', 'Official ACP Registry')

  return renderSection(caption, rows)
}
