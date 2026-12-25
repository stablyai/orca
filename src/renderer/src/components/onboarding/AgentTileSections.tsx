import { useTranslate } from '@/i18n/use-translate'
import type { AgentCatalogEntry } from '@/lib/agent-catalog/agent-catalog'
import { AgentSectionHeader } from './AgentPickerButton'

type RenderAgentTile = (agent: AgentCatalogEntry) => React.ReactNode

const agentGridClass =
  'grid gap-2.5 @min-[290px]/agent-grid:grid-cols-2 @min-[520px]/agent-grid:grid-cols-3'

export function AgentTilesSkeleton() {
  return (
    <div className={agentGridClass} aria-busy="true">
      {[0, 1, 2].map((key) => (
        <div
          key={key}
          className="h-[54px] animate-pulse rounded-lg border border-border bg-muted/50"
        />
      ))}
    </div>
  )
}

export function AgentTileSection({
  label,
  agents,
  renderTile
}: {
  /** Omitted: the grid stands without a header. */
  label?: string
  agents: readonly AgentCatalogEntry[]
  renderTile: RenderAgentTile
}) {
  return (
    <div className="space-y-3">
      {label !== undefined && <AgentSectionHeader label={label} count={agents.length} />}
      <div className={agentGridClass}>{agents.map((agent) => renderTile(agent))}</div>
    </div>
  )
}

/** Agents past the featured tiles: installed ones first, then the rest of the catalog. */
export function AgentOverflowSections({
  featuredHidden,
  fallbackRest,
  hasDetected,
  renderTile
}: {
  featuredHidden: readonly AgentCatalogEntry[]
  fallbackRest: readonly AgentCatalogEntry[]
  hasDetected: boolean
  renderTile: RenderAgentTile
}) {
  const t = useTranslate()
  return (
    <div className="space-y-5">
      {featuredHidden.length > 0 && (
        <div className={agentGridClass}>{featuredHidden.map((agent) => renderTile(agent))}</div>
      )}
      {fallbackRest.length > 0 && (
        <AgentTileSection
          label={
            hasDetected
              ? t('components.onboarding.agentStep.notInstalled', 'Not installed')
              : undefined
          }
          agents={fallbackRest}
          renderTile={renderTile}
        />
      )}
    </div>
  )
}
