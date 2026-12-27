import { RepoForkIndicator } from '@/components/repo/repo-fork-indicator'
import { getRepoForkParent } from '#shared/project/host-setup/repo-fork-parent'
import { isSingleHostProjectHeader, type GroupHeaderRow } from '#shared/sidebar-list/row-types'
import type { MergedProjectParts } from '../../workspace-card/identity/MergedProjectTitle'
import { HiddenWorktreesMark } from './HiddenWorktreesMark'
import { getSidebarHeaderVisual } from './header-visuals'
import { resolveProjectGroupHeaderColor } from './project-header-color'
import { RepoHeaderRepoButtons } from './repo-header-project-actions'
import { RepoScanUnavailableIndicator } from './RepoScanUnavailableIndicator'
import { sectionHeaderDragModel } from './section-header-drag-model'
import type { SectionHeaderRowContext } from './section-header-row-context'
import { SectionHeaderIcon } from './SectionHeaderIcon'

export type MergedProjectRow = {
  label: string
  hostLabel: string | undefined
  drag: ReturnType<typeof sectionHeaderDragModel>
  parts: MergedProjectParts
}

/** What a merged project's header lends to its only workspace's row: name, mark, buttons and dragging. */
export function mergedProjectRow(
  ctx: SectionHeaderRowContext,
  row: GroupHeaderRow
): MergedProjectRow | undefined {
  const { repo } = row
  if (!repo) {
    return undefined
  }
  const label = row.label ?? repo.displayName
  const iconRepo = row.iconRepo ?? repo
  return {
    label,
    hostLabel: ctx.projectHeaderHostContexts?.get(row.key)?.label,
    drag: sectionHeaderDragModel({
      row,
      headerDrag: ctx.headerDrag,
      isRepoHeader: true,
      projectGroupId: undefined,
      windowsAcceptDrops: Boolean(window.api?.ownership?.dropTarget)
    }),
    parts: {
      mark: (
        <SectionHeaderIcon
          repo={iconRepo}
          showsRepoColor={Boolean(
            resolveProjectGroupHeaderColor({
              groupBy: ctx.groupBy,
              headerKey: row.key,
              badgeColor: iconRepo.badgeColor
            })
          )}
          visual={getSidebarHeaderVisual(row.icon, ctx.workspaceStatuses)}
        />
      ),
      notices: (
        <>
          <RepoForkIndicator upstream={getRepoForkParent(repo)} />
          <RepoScanUnavailableIndicator repo={repo} headerHostId={row.hostId} />
          <HiddenWorktreesMark row={row} label={label} actions={ctx.hiddenWorktrees} />
        </>
      ),
      actions: (
        <RepoHeaderRepoButtons
          repo={repo}
          iconRepo={row.iconRepo}
          hostRepos={row.hostRepos}
          label={label}
          pinHost={isSingleHostProjectHeader(row)}
          hostLocalized={row.hostId !== undefined}
          projectGroups={ctx.projectGroups}
          actions={ctx.projectActions}
        />
      )
    }
  }
}
