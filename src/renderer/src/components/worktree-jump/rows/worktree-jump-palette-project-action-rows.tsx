import type React from 'react'
import { FolderTree } from 'lucide-react'
import { CommandItem } from '@/components/ui/command'
import { RepoMark } from '@/components/repo/RepoMark'
import { getPaletteHostBadge } from '@/components/cmd-j/palette-host-badge'
import { useTranslate } from '@/i18n/use-translate'
import type {
  ProjectTargetPaletteItem,
  QuickActionPaletteItem,
  SettingsPaletteItem
} from '../worktree-jump-palette-model'
import type { WorktreeJumpPaletteController } from '../use-worktree-jump-palette-controller'
import { PaletteHostBadgeChip } from '@/components/cmd-j/PaletteHostBadgeChip'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { BROWSER_NAVIGATION_ACTION_ID } from '../../cmd-j/browser-navigation-action'
import { WindowMarkerBadge } from '@/components/window-ownership/WindowMarkerBadge'
import {
  getProjectMarkerWindowKey,
  useWindowOwnershipIndex
} from '@/lib/workspace/ownership/window-ownership-index'

export function WorktreeJumpPaletteProjectRow({
  entry,
  renderKey,
  controller
}: {
  entry: ProjectTargetPaletteItem
  renderKey: string
  controller: WorktreeJumpPaletteController
}): React.JSX.Element {
  const t = useTranslate()
  const result = entry.result
  const isProject = result.kind === 'project'
  const ownershipIndex = useWindowOwnershipIndex()
  const projectHostId = isProject ? getRepoExecutionHostId(result.repo) : null
  const markerWindowKey =
    isProject && projectHostId
      ? getProjectMarkerWindowKey(projectHostId, result.repo.id, ownershipIndex)
      : null
  const hostBadge =
    isProject && projectHostId
      ? getPaletteHostBadge(projectHostId, controller.hostOptions, controller.hostFilterActive)
      : null
  const badgeLabel = isProject
    ? t('auto.components.WorktreeJumpPalette.projectBadge', 'Project')
    : t('auto.components.WorktreeJumpPalette.repoGroupBadge', 'Repo group')

  return (
    <CommandItem
      value={renderKey}
      onSelect={() => controller.handleSelectItem(entry)}
      shape="palette-row"
    >
      <div className="flex h-5 w-4 shrink-0 items-center justify-center self-start text-muted-foreground opacity-85 forced-colors:opacity-100">
        <FolderTree className="size-3.5" aria-hidden="true" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2.5">
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate text-[14px] font-semibold text-foreground">
                {result.title}
              </span>
              <span className="shrink-0 rounded-[6px] border border-border/60 bg-background/45 px-1.5 py-px text-[9px] font-medium leading-normal text-muted-foreground/88">
                {badgeLabel}
              </span>
            </div>
          </div>
          {isProject ? (
            <div className="flex shrink-0 items-center gap-1.5">
              {markerWindowKey ? <WindowMarkerBadge windowKey={markerWindowKey} /> : null}
              <PaletteHostBadgeChip badge={hostBadge} />
              <span className="inline-flex max-w-[180px] items-center gap-1.5 rounded-md border border-border bg-muted px-2 py-1 text-[11px] font-semibold leading-none text-foreground">
                <RepoMark repo={result.repo} />
                <span className="truncate">{result.repo.displayName}</span>
              </span>
            </div>
          ) : null}
        </div>
      </div>
    </CommandItem>
  )
}

export function WorktreeJumpPaletteActionRow({
  entry,
  renderKey,
  controller
}: {
  entry: SettingsPaletteItem | QuickActionPaletteItem
  renderKey: string
  controller: WorktreeJumpPaletteController
}): React.JSX.Element {
  const t = useTranslate()
  const result = entry.result
  const Icon = result.icon
  const kindLabel =
    entry.type === 'settings'
      ? t('auto.components.WorktreeJumpPalette.settingsBadge', 'Settings')
      : result.id === BROWSER_NAVIGATION_ACTION_ID
        ? t('worktreeJumpPalette.websiteBadge', 'Website')
        : t('auto.components.WorktreeJumpPalette.actionBadge', 'Action')

  return (
    <CommandItem
      value={renderKey}
      disabled={entry.type === 'quick-action' && entry.result.disabled}
      onSelect={() => controller.handleSelectItem(entry)}
      shape="palette-row"
    >
      <div className="flex h-5 w-4 shrink-0 items-center justify-center self-start text-muted-foreground opacity-85 forced-colors:opacity-100">
        <Icon className="size-3.5" aria-hidden="true" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[14px] font-semibold tracking-[-0.01em] text-foreground">
            {result.title}
          </span>
          <span className="shrink-0 rounded-[6px] border border-border/60 bg-background/45 px-1.5 py-px text-[9px] font-medium leading-normal text-muted-foreground/88">
            {kindLabel}
          </span>
        </div>
        <div className="mt-1 truncate text-[12px] leading-5 text-muted-foreground/88">
          {result.description}
        </div>
      </div>
    </CommandItem>
  )
}
