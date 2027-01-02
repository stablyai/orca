import type { AcpRegistryCatalogEntry } from '#shared/acp/acp-registry-types'
import { formatCustomAcpArgsText, type CustomAcpAgentConfig } from '#shared/acp/custom-acp-agents'
import { customAcpAgentIcon } from '#shared/acp/custom-acp-agent-icon'
import {
  BotAppCaption,
  BotAppGrid,
  BotAppRow,
  BotAppRowButton
} from '@/components/bots/apps/BotAppRow'
import { ManageButton } from '@/components/bots/apps/BotAppsRows'
import { matchesAppQuery } from '@/components/bots/apps/bot-app-catalog'
import { useTranslate } from '@/i18n/use-translate'
import { AcpRegistryAgentMark } from './AcpRegistryAgentMark'

export type AcpRegistryCatalogView = 'all' | 'builtin' | 'mine'

export function AcpRegistryCatalogList({
  view,
  query,
  entries,
  configuredAgents,
  acpAtLimit = false,
  onSelectEntry,
  onManage,
  noMatch
}: {
  view: AcpRegistryCatalogView
  query: string
  entries: readonly AcpRegistryCatalogEntry[]
  configuredAgents: readonly CustomAcpAgentConfig[]
  acpAtLimit?: boolean
  onSelectEntry: (entry: AcpRegistryCatalogEntry) => void
  onManage: (agent: CustomAcpAgentConfig) => void
  noMatch: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()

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
      mine.map((agent) => {
        const icon = customAcpAgentIcon(agent)
        return (
          <BotAppRow
            key={agent.id}
            logo={
              <AcpRegistryAgentMark
                name={agent.name}
                icon={icon?.url}
                monochrome={icon?.monochrome ?? true}
              />
            }
            added
            name={agent.name}
            tag={agent.registry ? `v${agent.registry.version}` : undefined}
            line={[agent.command, formatCustomAcpArgsText(agent.args)].filter(Boolean).join(' ')}
            action={<ManageButton name={agent.name} onClick={() => onManage(agent)} />}
          />
        )
      })
    )
  }

  const entryRow = (entry: AcpRegistryCatalogEntry): React.JSX.Element => {
    const installed = configuredAgents.find((agent) => agent.registry?.id === entry.id)
    const tag = entry.builtInAgent
      ? t('settings.chat.acpRegistry.tagBuiltIn', 'Built in')
      : entry.version
        ? `v${entry.version}`
        : undefined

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
            <BotAppRowButton disabled={acpAtLimit} onClick={() => onSelectEntry(entry)}>
              {t('bots.apps.add', 'Add')}
            </BotAppRowButton>
          )
        }
      />
    )
  }

  const filtered = entries.filter(
    (entry) =>
      (view === 'builtin'
        ? Boolean(entry.builtInAgent)
        : !entry.builtInAgent || query.trim() !== '') &&
      matchesAppQuery(query, entry.name, `${entry.id} ${entry.description}`)
  )
  const rows = filtered.map(entryRow)
  const caption =
    view === 'builtin'
      ? t('settings.chat.acpRegistry.captionBuiltIn', 'Built in to Orca')
      : t('settings.chat.acpRegistry.captionRegistry', 'Official ACP Registry')

  return renderSection(caption, rows)
}
