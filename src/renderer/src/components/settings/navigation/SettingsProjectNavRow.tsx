import { useState } from 'react'
import { ChevronRight, FolderGit2, Laptop, Server, Terminal } from 'lucide-react'
import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { GitHubRepositoryIdentity } from '../../../../../shared/github/repositories/repository-identity'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { getRepoHostIdentityForParts } from '../../../../../shared/repository/repo-host-identity'
import type { RepoIcon } from '../../../../../shared/repository/appearance/repo-icon'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { useSettingsCheckoutLabels } from './use-settings-checkout-labels'
import { RepoForkIndicator } from '../../repo/repo-fork-indicator'
import { RepoIconGlyph } from '../../repo/repo-icon'
import { Button } from '../../ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../ui/collapsible'
import {
  getSettingsSetupCheckoutKey,
  type SettingsProject,
  type SettingsProjectHostSelection
} from './settings-project-list'
import { getSettingsCheckoutHostId, groupSettingsCheckoutsByHost } from './settings-checkout-list'
import {
  getSettingsProjectNavPaddingStart,
  SETTINGS_CHECKOUT_EXTRA_INDENT
} from './settings-project-tree'

export function SettingsCheckoutHostIcon({
  setup
}: {
  setup: ProjectHostSetup
}): React.JSX.Element {
  const kind = parseExecutionHostId(getSettingsCheckoutHostId(setup))?.kind
  const Icon = kind === 'local' ? Laptop : kind === 'ssh' ? Terminal : Server
  return <Icon className="size-4 shrink-0" aria-hidden />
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

function CheckoutNavRows({
  project,
  checkoutRepos,
  selected,
  paddingInlineStart,
  navItemClassName,
  onSelect
}: {
  project: SettingsProject
  checkoutRepos?: ReadonlyMap<string, Repo>
  selected?: ProjectHostSetup
  paddingInlineStart: number
  navItemClassName: (active: boolean) => string
  onSelect: (setup: ProjectHostSetup) => void
}): React.JSX.Element {
  const labels = useSettingsCheckoutLabels(project.setups)
  const groups = groupSettingsCheckoutsByHost(project.setups)
  return (
    <>
      {groups.flat().map((setup) => {
        const active = setup === selected
        const repo = checkoutRepos?.get(getRepoHostIdentityForParts(setup.repoId, setup.hostId))
        const { label, host, includesHost } = labels.get(setup)!
        return (
          <button
            key={getSettingsSetupCheckoutKey(setup)}
            type="button"
            aria-current={active ? 'page' : undefined}
            data-current={active ? 'true' : undefined}
            onClick={() => onSelect(setup)}
            style={{ paddingInlineStart }}
            className={cn(navItemClassName(active), 'mt-1 first:mt-0')}
            title={`${host} · ${setup.path}`}
          >
            {repo?.repoIcon ? (
              <RepoIconGlyph
                repoIcon={repo.repoIcon}
                color={repo.badgeColor}
                className="size-4 shrink-0"
                iconClassName="size-3.5"
              />
            ) : (
              <SettingsCheckoutHostIcon setup={setup} />
            )}
            <span className="truncate">{label}</span>
            {groups.length > 1 && !includesHost ? (
              <span className="truncate text-muted-foreground">{host}</span>
            ) : null}
          </button>
        )
      })}
    </>
  )
}

export function SettingsProjectNavRow({
  section,
  depth = 0,
  suffix,
  active,
  activeCheckout,
  checkoutRepos,
  revealRequestTick,
  navItemClassName,
  onSelectSection
}: {
  section: SettingsProjectNavSection
  depth?: number
  suffix?: string
  active: boolean
  activeCheckout?: ProjectHostSetup
  checkoutRepos?: ReadonlyMap<string, Repo>
  revealRequestTick: number
  navItemClassName: (active: boolean) => string
  onSelectSection: (sectionId: string, checkout?: SettingsProjectHostSelection) => void
}): React.JSX.Element {
  const t = useTranslate()
  const project = section.project
  const expandable = project && !isFolderRepo(project.project) && project.setups.length > 1
  const selected = active && expandable ? (activeCheckout ?? section.activeCheckout) : undefined
  const revealKey = selected
    ? `${revealRequestTick}:${getSettingsSetupCheckoutKey(selected)}`
    : null
  const [lastReveal, setLastReveal] = useState(revealKey)
  const [open, setOpen] = useState(Boolean(selected))
  if (lastReveal !== revealKey) {
    setLastReveal(revealKey)
    if (selected) {
      setOpen(true)
    }
  }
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
          title={suffix ? `${section.title} · ${suffix}` : section.title}
        >
          {expandable ? (
            <FolderGit2 className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          ) : (
            <RepoIconGlyph
              repoIcon={section.repoIcon}
              color={section.badgeColor}
              className="size-4 shrink-0 text-muted-foreground"
              iconClassName="size-3.5"
            />
          )}
          <span className="min-w-0 truncate">
            {section.title}
            {suffix ? <span className="text-muted-foreground"> {suffix}</span> : null}
          </span>
          <RepoForkIndicator upstream={section.upstream} />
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
                className={cn('motion-safe:transition-transform duration-150', open && 'rotate-90')}
              />
            </Button>
          </CollapsibleTrigger>
        ) : null}
      </div>
      {expandable && open ? (
        <CollapsibleContent className="mt-1">
          <CheckoutNavRows
            project={project}
            checkoutRepos={checkoutRepos}
            selected={selected}
            paddingInlineStart={checkoutPaddingStart}
            navItemClassName={navItemClassName}
            onSelect={(setup) =>
              onSelectSection(section.id, {
                selectionKey: project.selectionKey,
                hostId: setup.hostId,
                setupId: setup.id
              })
            }
          />
        </CollapsibleContent>
      ) : null}
    </Collapsible>
  )
}
