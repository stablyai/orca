import { Laptop, Server, Terminal, type LucideIcon } from 'lucide-react'
import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import { cn } from '@/lib/class-names'
import type { Translate } from '@/i18n/use-translate'
import type { SettingsProject } from './settings-project-list'
import { getSettingsCheckoutHostId } from './settings-checkout-list'

type CheckoutHostKind = 'local' | 'ssh' | 'runtime'
export const CHECKOUT_HOST_KIND_ICONS: Record<CheckoutHostKind, LucideIcon> = {
  local: Laptop,
  ssh: Terminal,
  runtime: Server
}

export function getCheckoutHostKind(setup: ProjectHostSetup): CheckoutHostKind {
  return parseExecutionHostId(getSettingsCheckoutHostId(setup))?.kind ?? 'runtime'
}

export function hasMultipleSettingsCheckouts(project: SettingsProject | undefined): boolean {
  return !!project && !isFolderRepo(project.project) && project.setups.length > 1
}

export type SettingsCheckoutHostCountsSummary = {
  counts: { kind: CheckoutHostKind; count: number }[]
  label: string
}

/** Counts replace the host suffix, which names only one of a multi-checkout project's hosts. */
export function getSettingsCheckoutHostCounts(
  project: SettingsProject | undefined,
  t: Translate
): SettingsCheckoutHostCountsSummary | null {
  if (!project || !hasMultipleSettingsCheckouts(project)) {
    return null
  }
  const kinds = project.setups.map(getCheckoutHostKind)
  const labels: Record<CheckoutHostKind, (count: number) => string> = {
    local: (count) =>
      t('settings.projects.checkoutsOnThisComputer', '{{count}} on this computer', { count }),
    ssh: (count) => t('settings.projects.checkoutsOverSsh', '{{count}} over SSH', { count }),
    runtime: (count) =>
      t('settings.projects.checkoutsOnServers', '{{count}} on servers', {
        count,
        defaultValue_one: '{{count}} on a server'
      })
  }
  const counts = (['local', 'ssh', 'runtime'] as const)
    .map((kind) => ({ kind, count: kinds.filter((k) => k === kind).length }))
    .filter(({ count }) => count > 0)
  return { counts, label: counts.map(({ kind, count }) => labels[kind](count)).join(', ') }
}

export function SettingsCheckoutHostCounts({
  summary,
  className,
  title
}: {
  summary: SettingsCheckoutHostCountsSummary
  className?: string
  title?: string
}): React.JSX.Element {
  return (
    <span
      role="img"
      aria-label={summary.label}
      title={title}
      className={cn(
        'inline-flex shrink-0 items-center gap-2 text-3xs text-muted-foreground tabular-nums',
        className
      )}
    >
      {summary.counts.map(({ kind, count }) => {
        const Icon = CHECKOUT_HOST_KIND_ICONS[kind]
        return (
          <span key={kind} className="inline-flex items-center gap-0.5">
            <Icon className="size-3" aria-hidden />
            {count}
          </span>
        )
      })}
    </span>
  )
}
