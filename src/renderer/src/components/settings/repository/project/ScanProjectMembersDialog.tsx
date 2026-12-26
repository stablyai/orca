import { useId, useMemo, type Dispatch, type SetStateAction } from 'react'
import { GitBranch, Loader2 } from 'lucide-react'
import type {
  NestedRepoCandidate,
  NestedRepoScanResult
} from '../../../../../../shared/project/groups/project-group-types'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Button } from '../../../ui/button'
import { Checkbox } from '../../../ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'
import { NestedRepoScanLimitNotice } from '../../../repo/NestedRepoScanLimitNotice'
import { SettingsBadge } from '../../form-controls/SettingsFormControls'
import { formatScanCandidateRelativePath } from './project-member-folder-scan'

type ScanProjectMembersDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  scan: NestedRepoScanResult | null
  candidates: readonly NestedRepoCandidate[]
  alreadyLinkedCount: number
  selectedPaths: ReadonlySet<string>
  onSelectedPathsChange: Dispatch<SetStateAction<Set<string>>>
  hostLabel?: string | null
  errorText?: string | null
  saving: boolean
  onConfirm: () => void
}

export function ScanProjectMembersDialog({
  open,
  onOpenChange,
  scan,
  candidates,
  alreadyLinkedCount,
  selectedPaths,
  onSelectedPathsChange,
  hostLabel,
  errorText,
  saving,
  onConfirm
}: ScanProjectMembersDialogProps): React.JSX.Element {
  const t = useTranslate()
  const baseId = useId()
  const selectAllId = `${baseId}-select-all`

  const hasLinkedWorktrees = useMemo(
    () => candidates.some((candidate) => candidate.isLinkedWorktree),
    [candidates]
  )
  const hasUnknownMetadata = useMemo(
    () => candidates.some((candidate) => candidate.gitMetadataUnknown),
    [candidates]
  )
  const selectedCount = useMemo(
    () => candidates.filter((candidate) => selectedPaths.has(candidate.path)).length,
    [candidates, selectedPaths]
  )
  const allSelected = candidates.length > 0 && selectedCount === candidates.length
  const isMixed = selectedCount > 0 && !allSelected
  const showScanLimitNotice = Boolean(scan && (scan.truncated || scan.timedOut || scan.stopped))

  const toggleAll = (): void => {
    onSelectedPathsChange((previous) => {
      if (candidates.length > 0 && candidates.every((candidate) => previous.has(candidate.path))) {
        return new Set()
      }
      return new Set(candidates.map((candidate) => candidate.path))
    })
  }

  const toggleCandidate = (candidatePath: string, checked: boolean): void => {
    onSelectedPathsChange((previous) => {
      const next = new Set(previous)
      if (checked) {
        next.add(candidatePath)
      } else {
        next.delete(candidatePath)
      }
      return next
    })
  }

  const foundSummary = hostLabel
    ? t(
        'settings.project.members.scanDialog.foundOnHost',
        'Found {{count}} new repositories in {{path}} on {{host}}.',
        {
          count: candidates.length,
          path: scan?.selectedPath ?? '',
          host: hostLabel,
          defaultValue_one: 'Found {{count}} new repository in {{path}} on {{host}}.'
        }
      )
    : t(
        'settings.project.members.scanDialog.foundLocal',
        'Found {{count}} new repositories in {{path}}.',
        {
          count: candidates.length,
          path: scan?.selectedPath ?? '',
          defaultValue_one: 'Found {{count}} new repository in {{path}}.'
        }
      )

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => (!saving ? onOpenChange(nextOpen) : undefined)}>
      <DialogContent size="list" busy={saving}>
        <DialogHeader>
          <DialogTitle>
            {t('settings.project.members.scanDialog.title', 'Add repositories from folder')}
          </DialogTitle>
          <DialogDescription className="break-words">
            {foundSummary}
            {alreadyLinkedCount > 0
              ? ` ${t(
                  'settings.project.members.scanDialog.alreadyLinkedSkipped',
                  '{{count}} already linked skipped.',
                  {
                    count: alreadyLinkedCount,
                    defaultValue_one: '{{count}} already linked skipped.'
                  }
                )}`
              : ''}
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 min-w-0 flex-col gap-2.5">
          <div className="flex max-h-64 min-h-0 min-w-0 flex-col overflow-hidden rounded-md border border-border bg-background/60">
            <label
              htmlFor={selectAllId}
              className="flex min-w-0 cursor-pointer items-center gap-2.5 bg-muted/30 px-3 py-2 text-sm hover:bg-muted/50"
            >
              <Checkbox
                id={selectAllId}
                checked={allSelected ? true : isMixed ? 'indeterminate' : false}
                disabled={saving || candidates.length === 0}
                onCheckedChange={toggleAll}
                aria-label={
                  allSelected
                    ? t('auto.components.repo.NestedRepoChecklist.929734aea5', 'Deselect all')
                    : t('auto.components.repo.NestedRepoChecklist.91b5bcadb6', 'Select all')
                }
              />
              <span className="min-w-0 truncate text-[12.5px] font-semibold text-foreground">
                {allSelected
                  ? t('auto.components.repo.NestedRepoChecklist.929734aea5', 'Deselect all')
                  : t('auto.components.repo.NestedRepoChecklist.91b5bcadb6', 'Select all')}
              </span>
              <span className="ml-auto shrink-0 text-[11px] tabular-nums text-muted-foreground">
                {t(
                  'auto.components.repo.NestedRepoChecklist.selectedOfTotal',
                  '{{selected}} of {{total}} selected',
                  { selected: selectedCount, total: candidates.length }
                )}
              </span>
            </label>

            <ul className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
              {candidates.map((candidate, index) => {
                const checkboxId = `${baseId}-candidate-${index}`
                const isSelected = selectedPaths.has(candidate.path)
                const relativePath = scan
                  ? formatScanCandidateRelativePath(scan.selectedPath, candidate.path)
                  : candidate.path

                return (
                  <li key={candidate.path}>
                    <label
                      htmlFor={checkboxId}
                      className="flex min-w-0 max-w-full cursor-pointer items-start gap-2.5 overflow-hidden border-t border-border px-3 py-2 text-sm hover:bg-accent"
                    >
                      <Checkbox
                        id={checkboxId}
                        className="mt-0.5"
                        checked={isSelected}
                        disabled={saving}
                        onCheckedChange={(checked) =>
                          toggleCandidate(candidate.path, checked === true)
                        }
                      />
                      <GitBranch className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <span
                            className={cn(
                              'min-w-0 truncate text-[13px] font-medium',
                              isSelected ? 'text-foreground' : 'text-muted-foreground'
                            )}
                          >
                            {candidate.displayName}
                          </span>
                          {candidate.isLinkedWorktree ? (
                            <SettingsBadge tone="muted">
                              {t(
                                'settings.project.members.scanDialog.linkedWorktreeBadge',
                                'Linked worktree'
                              )}
                            </SettingsBadge>
                          ) : null}
                          {candidate.gitMetadataUnknown ? (
                            <SettingsBadge tone="muted">
                              {t(
                                'settings.project.members.scanDialog.unverifiedGitBadge',
                                'Unverified Git metadata'
                              )}
                            </SettingsBadge>
                          ) : null}
                        </div>
                        <div
                          title={candidate.path}
                          className="truncate font-mono text-2xs text-muted-foreground"
                        >
                          {relativePath}
                        </div>
                      </div>
                    </label>
                  </li>
                )
              })}
            </ul>
          </div>

          {hasLinkedWorktrees ? (
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.project.members.scanDialog.linkedWorktreeHint',
                'Linked worktrees belong to existing tasks and are unchecked by default.'
              )}
            </p>
          ) : null}

          {hasUnknownMetadata ? (
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.project.members.scanDialog.unverifiedGitHint',
                'Folders with unreadable Git metadata are unchecked by default.'
              )}
            </p>
          ) : null}

          {showScanLimitNotice && scan ? <NestedRepoScanLimitNotice scan={scan} /> : null}

          {errorText ? <p className="text-xs text-destructive">{errorText}</p> : null}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={saving}
            onClick={() => onOpenChange(false)}
          >
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={saving || selectedCount === 0}
            onClick={onConfirm}
          >
            {saving ? <Loader2 className="size-3.5 animate-spin" /> : null}
            {t('settings.project.members.scanDialog.confirmAdd', 'Add {{count}} repositories', {
              count: selectedCount,
              defaultValue_one: 'Add {{count}} repository'
            })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
