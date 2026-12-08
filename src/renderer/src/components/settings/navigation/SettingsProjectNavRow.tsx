import { useState } from 'react'
import { ChevronRight, Laptop, Server, Terminal, type LucideIcon } from 'lucide-react'
import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { GitHubRepositoryIdentity } from '../../../../../shared/github/repositories/repository-identity'
import type { RepoIcon } from '../../../../../shared/repository/appearance/repo-icon'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { RepoForkIndicator } from '../../repo/repo-fork-indicator'
import { RepoIconGlyph } from '../../repo/repo-icon'
import { Button } from '../../ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../ui/collapsible'
import {
  getSettingsSetupCheckoutKey,
  type SettingsProject,
  type SettingsProjectHostSelection
} from './settings-project-list'
import {
  getSettingsCheckoutFolderName,
  getSettingsCheckoutHostId,
  groupSettingsCheckoutsByHost
} from './settings-checkout-list'
import {
  getSettingsProjectNavPaddingStart,
  SETTINGS_CHECKOUT_EXTRA_INDENT
} from './settings-project-tree'

type CheckoutHostKind = 'local' | 'ssh' | 'runtime'
const CHECKOUT_HOST_KIND_ICONS: Record<CheckoutHostKind, LucideIcon> = {
  local: Laptop,
  ssh: Terminal,
  runtime: Server
}

function getCheckoutHostKind(setup: ProjectHostSetup): CheckoutHostKind {
  return parseExecutionHostId(getSettingsCheckoutHostId(setup))?.kind ?? 'runtime'
}

export function SettingsCheckoutHostIcon({
  setup
}: {
  setup: ProjectHostSetup
}): React.JSX.Element {
  const Icon = CHECKOUT_HOST_KIND_ICONS[getCheckoutHostKind(setup)]
  return <Icon className="size-4 shrink-0" aria-hidden />
}

function getCheckoutHostCounts(setups: ProjectHostSetup[], t: Translate) {
  const kinds = setups.map(getCheckoutHostKind)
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

function SettingsCheckoutHostCounts({
  counts,
  label
}: ReturnType<typeof getCheckoutHostCounts>): React.JSX.Element {
  return (
    <span
      role="img"
      aria-label={label}
      className="ms-auto inline-flex shrink-0 items-center gap-2 text-3xs text-muted-foreground tabular-nums"
    >
      {counts.map(({ kind, count }) => {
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

export function selectSettingsCheckoutHostLabel(
  state: AppState,
  setup: ProjectHostSetup,
  t: Translate
): string {
  const hostId = getSettingsCheckoutHostId(setup)
  const label = selectExecutionHostDisplayLabel(state, hostId, {
    sshEnvironmentId: setup.runtimeOwnerEnvironmentId,
    t
  })
  return parseExecutionHostId(hostId)?.kind === 'ssh' && hostId !== setup.hostId
    ? t('auto.components.settings.RepositoryPane.nestedHostLabel', '{{value0}} via {{value1}}', {
        value0: label,
        value1: selectExecutionHostDisplayLabel(state, setup.hostId, { t })
      })
    : label
}
export type SettingsProjectNavSection = {
  id: string
  title: string
  project?: SettingsProject
  activeCheckout?: ProjectHostSetup
  badgeColor?: string
  repoIcon?: RepoIcon | null
  upstream?: GitHubRepositoryIdentity | null
}

function CheckoutNavRow({
  setup,
  sharedHost,
  active,
  paddingInlineStart,
  className,
  onSelect
}: {
  setup: ProjectHostSetup
  sharedHost: boolean
  active: boolean
  paddingInlineStart: number
  className: string
  onSelect: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const host = useAppStore((state) => selectSettingsCheckoutHostLabel(state, setup, t))
  return (
    <button
      type="button"
      aria-current={active ? 'page' : undefined}
      data-current={active ? 'true' : undefined}
      onClick={onSelect}
      style={{ paddingInlineStart }}
      className={className}
      title={`${host} · ${setup.path}`}
    >
      <SettingsCheckoutHostIcon setup={setup} />
      <span className="truncate">{sharedHost ? getSettingsCheckoutFolderName(setup) : host}</span>
    </button>
  )
}

export function SettingsProjectNavRow({
  section,
  depth = 0,
  suffix,
  active,
  activeCheckout,
  navItemClassName,
  onSelectSection
}: {
  section: SettingsProjectNavSection
  depth?: number
  suffix?: string
  active: boolean
  activeCheckout?: ProjectHostSetup
  navItemClassName: (active: boolean) => string
  onSelectSection: (sectionId: string, checkout?: SettingsProjectHostSelection) => void
}): React.JSX.Element {
  const t = useTranslate()
  const project = section.project
  const expandable = project && !isFolderRepo(project.project) && project.setups.length > 1
  const [open, setOpen] = useState(false)
  const hostCounts = expandable ? getCheckoutHostCounts(project.setups, t) : null
  // A suffix names one checkout's host, so a multi-checkout row shows counts instead.
  const rowDetail = hostCounts?.label ?? suffix
  const parentActive = active && !(expandable && open)
  const rowPaddingStart = getSettingsProjectNavPaddingStart(depth)
  const checkoutPaddingStart = getSettingsProjectNavPaddingStart(
    depth,
    SETTINGS_CHECKOUT_EXTRA_INDENT
  )
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-current={parentActive ? 'page' : undefined}
          data-current={parentActive ? 'true' : undefined}
          onClick={() => onSelectSection(section.id)}
          style={{ paddingInlineStart: rowPaddingStart }}
          className={cn(navItemClassName(parentActive), 'min-w-0 flex-1')}
          title={rowDetail ? `${section.title} · ${rowDetail}` : section.title}
        >
          <RepoIconGlyph
            repoIcon={section.repoIcon}
            color={section.badgeColor}
            className="size-4 shrink-0 text-muted-foreground"
            iconClassName="size-3.5"
          />
          <span className="min-w-0 truncate">
            {section.title}
            {suffix && !hostCounts ? (
              <span className="text-muted-foreground"> {suffix}</span>
            ) : null}
          </span>
          <RepoForkIndicator upstream={section.upstream} />
          {hostCounts ? <SettingsCheckoutHostCounts {...hostCounts} /> : null}
          {!expandable &&
          project &&
          parseExecutionHostId(getSettingsCheckoutHostId(project.setups[0]))?.kind === 'ssh' ? (
            <span className="ms-auto inline-flex shrink-0 items-center gap-1 text-3xs text-muted-foreground">
              <Server className="size-3" />
              {t('auto.components.settings.SettingsSidebar.e0900f83e7', 'SSH')}
            </span>
          ) : null}
        </button>
        {expandable ? (
          <CollapsibleTrigger asChild>
            <Button
              type="button"
              variant="ghost-inset"
              size="icon-xs"
              aria-label={t('settings.projects.showCheckouts', 'Show checkouts for {{name}}', {
                name: section.title
              })}
            >
              <ChevronRight
                className={cn('transition-transform duration-150', open && 'rotate-90')}
              />
            </Button>
          </CollapsibleTrigger>
        ) : null}
      </div>
      {expandable && open ? (
        <CollapsibleContent className="mt-1">
          {groupSettingsCheckoutsByHost(project.setups).flatMap((group) =>
            group.map((setup) => {
              const checkoutActive = active && setup === (activeCheckout ?? section.activeCheckout)
              return (
                <CheckoutNavRow
                  key={getSettingsSetupCheckoutKey(setup)}
                  setup={setup}
                  sharedHost={group.length > 1}
                  active={checkoutActive}
                  paddingInlineStart={checkoutPaddingStart}
                  className={cn(navItemClassName(checkoutActive), 'mt-1 first:mt-0')}
                  onSelect={() =>
                    onSelectSection(section.id, {
                      selectionKey: project.selectionKey,
                      hostId: setup.hostId,
                      setupId: setup.id
                    })
                  }
                />
              )
            })
          )}
        </CollapsibleContent>
      ) : null}
    </Collapsible>
  )
}
