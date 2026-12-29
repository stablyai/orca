import type React from 'react'
import { Server, ServerOff } from 'lucide-react'
import { CommandItem } from '@/components/ui/command'
import { PaletteWorktreeStatusDot } from '@/components/cmd-j/palette-live-status'
import { RepoBadgeMark } from '@/components/repo/RepoBadgeLabel'
import { RepoMark } from '@/components/repo/RepoMark'
import { getPaletteHostBadge } from '@/components/cmd-j/palette-host-badge'
import {
  resolveWorktreeBranchLabel,
  resolveWorktreeDisplayName
} from '@/lib/workspace/display/worktree-default-display-name'
import { useTranslate } from '@/i18n/use-translate'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { useWorktreeHostConnection } from '@/lib/workspace/ownership/worktree-host-connection-phase'
import {
  isPaletteCurrentWorktree,
  getPaletteWorktreeExecutionHostId,
  resolvePaletteRepoForWorktree
} from '@/lib/workspace/search/palette-repo-resolution'
import { formatPaletteSessionAge } from '@/components/cmd-j/palette-session-age'
import type { WorktreePaletteItem } from '../worktree-jump-palette-model'
import type { WorktreeJumpPaletteController } from '../use-worktree-jump-palette-controller'
import { getWorkspaceLastActiveAt } from '../../../../../shared/workspace-cleanup/workspace-last-active'
import { getWorktreeVisitTimestamp } from '@/lib/workspace/activation/worktree-visit-recency'
import { HighlightedText } from '@/components/ui/highlighted-text'
import { PaletteHostBadgeChip } from '@/components/cmd-j/PaletteHostBadgeChip'
import { getPaletteSupportingTextLabel } from './worktree-jump-palette-row-content'
import { useFilterHiddenCopy } from '@/components/sidebar/filter-hidden-badge'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { WindowMarkerBadge } from '@/components/window-ownership/WindowMarkerBadge'
import {
  getWorkspaceMarkerWindowKey,
  useWindowOwnershipIndex
} from '@/lib/workspace/ownership/window-ownership-index'

export function WorktreeJumpPaletteWorktreeRow({
  entry,
  renderKey,
  controller
}: {
  entry: WorktreePaletteItem
  renderKey: string
  controller: Pick<
    WorktreeJumpPaletteController,
    | 'repoMap'
    | 'repoByHostIdentity'
    | 'activeWorktreeId'
    | 'activeWorkspaceExecutionHostId'
    | 'hostOptions'
    | 'hostFilterActive'
    | 'hasQuery'
    | 'lastVisitedAtByWorktreeId'
    | 'paletteNowMs'
    | 'handleSelectItem'
    | 'filterHiddenIdentities'
  >
}): React.JSX.Element {
  const t = useTranslate()
  const filterHiddenCopy = useFilterHiddenCopy()
  const { repoMap, activeWorktreeId, hostOptions, hostFilterActive, handleSelectItem } = controller
  const worktree = entry.worktree
  const repo = resolvePaletteRepoForWorktree(worktree, repoMap, controller.repoByHostIdentity)
  const repoName = repo?.displayName ?? ''
  const branch = resolveWorktreeBranchLabel(worktree)
  const worktreeLabel = resolveWorktreeDisplayName(worktree)
  const isCurrentWorktree = isPaletteCurrentWorktree(
    worktree,
    activeWorktreeId,
    controller.activeWorkspaceExecutionHostId
  )
  const sessionAge = formatPaletteSessionAge(
    controller.hasQuery
      ? entry.match.lastActiveAt
      : getWorkspaceLastActiveAt(
          worktree.lastActivityAt,
          getWorktreeVisitTimestamp(controller.lastVisitedAtByWorktreeId, worktree)
        ),
    controller.paletteNowMs,
    t
  )
  const executionHostId =
    getPaletteWorktreeExecutionHostId(worktree) ?? (repo ? getRepoExecutionHostId(repo) : null)
  const hostConnection = useWorktreeHostConnection(worktree.id, { executionHostId })
  const isSshDisconnected = hostConnection.phase === 'unavailable'
  const hostBadge = getPaletteHostBadge(executionHostId, hostOptions, hostFilterActive)
  const ownershipIndex = useWindowOwnershipIndex()
  const markerWindowKey = getWorkspaceMarkerWindowKey(worktree.id, executionHostId, ownershipIndex)

  return (
    <CommandItem
      value={renderKey}
      onSelect={() => handleSelectItem(entry)}
      data-current={isCurrentWorktree ? 'true' : undefined}
      shape="palette-row"
    >
      <div className="flex h-5 w-4 shrink-0 items-center justify-center self-start">
        <PaletteWorktreeStatusDot worktree={worktree} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2.5">
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              {hostConnection.targetId && (
                <span
                  aria-label={
                    isSshDisconnected
                      ? t('auto.components.WorktreeJumpPalette.63c2be1914', 'SSH disconnected')
                      : t('auto.components.WorktreeJumpPalette.34c8fbb46e', 'SSH remote')
                  }
                  className="shrink-0 inline-flex items-center"
                >
                  {isSshDisconnected ? (
                    <ServerOff className="size-3.5 text-destructive" aria-hidden="true" />
                  ) : (
                    <Server className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  )}
                </span>
              )}
              <span className="truncate text-[14px] font-semibold text-foreground">
                <HighlightedText text={worktreeLabel} matchRanges={entry.match.displayNameRanges} />
              </span>
              {sessionAge ? (
                <span
                  aria-label={t(
                    'auto.components.WorktreeJumpPalette.lastActiveTime',
                    'Last active {{value0}} ago',
                    { value0: sessionAge }
                  )}
                  className="shrink-0 text-[11px] font-medium tabular-nums text-muted-foreground/70"
                >
                  {sessionAge}
                </span>
              ) : null}
              {isCurrentWorktree && (
                <span className="shrink-0 self-center rounded-[6px] border border-border/60 bg-background/45 px-1.5 py-px text-[9px] font-medium leading-normal text-muted-foreground/88">
                  {t('auto.components.WorktreeJumpPalette.556e7232ca', 'Current')}
                </span>
              )}
              {worktree.isMainWorktree && (
                <span className="shrink-0 self-center rounded border border-muted-foreground/30 bg-muted-foreground/5 px-1.5 py-px text-[9px] font-medium leading-normal text-muted-foreground">
                  {t('auto.components.WorktreeJumpPalette.739bda980c', 'primary')}
                </span>
              )}
              {controller.filterHiddenIdentities.has(getWorktreeHostIdentity(worktree)) && (
                <span
                  aria-label={filterHiddenCopy.hint}
                  title={filterHiddenCopy.hint}
                  data-filter-hidden-badge=""
                  className="shrink-0 self-center rounded border border-dashed border-muted-foreground/30 px-1.5 py-px text-[9px] font-medium leading-normal text-muted-foreground"
                >
                  {filterHiddenCopy.label}
                </span>
              )}
              {branch.trim().length > 0 ? (
                <>
                  <span className="shrink-0 text-muted-foreground/45">·</span>
                  <span className="truncate text-[12px] font-medium text-muted-foreground/92">
                    <HighlightedText text={branch} matchRanges={entry.match.branchRanges} />
                  </span>
                </>
              ) : null}
            </div>
            {entry.match.supportingText && (
              <div className="mt-1.5 flex min-w-0 items-center gap-2 text-[12px] leading-5 text-muted-foreground/88">
                <span className="inline-flex h-[18px] shrink-0 items-center rounded border border-border bg-foreground/[0.04] px-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {getPaletteSupportingTextLabel(entry.match.supportingText.labelKind, t)}
                </span>
                <span className="truncate">
                  <HighlightedText
                    text={entry.match.supportingText.text}
                    matchRanges={entry.match.supportingText.matchRanges}
                  />
                </span>
              </div>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {markerWindowKey ? <WindowMarkerBadge windowKey={markerWindowKey} /> : null}
            <PaletteHostBadgeChip badge={hostBadge} />
            {repoName && (
              <span className="inline-flex max-w-[180px] items-center gap-1.5 rounded-md border border-border bg-muted px-2 py-1 text-[11px] font-semibold leading-none text-foreground">
                {repo ? <RepoMark repo={repo} /> : <RepoBadgeMark color={undefined} />}
                <span className="truncate">
                  <HighlightedText text={repoName} matchRanges={entry.match.repoRanges} />
                </span>
              </span>
            )}
          </div>
        </div>
      </div>
    </CommandItem>
  )
}
