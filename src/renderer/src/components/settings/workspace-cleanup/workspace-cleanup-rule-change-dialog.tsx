import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { formatBytes } from '../../../../../shared/text/format-bytes'
import type { WorkspaceCleanupPreviewRow } from '../../../../../shared/workspace-cleanup/workspace-cleanup-run'
import { Button } from '../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../ui/dialog'
import { workspaceCleanupRowKey } from './workspace-cleanup-workspace-line'
import { WorkspaceCleanupRuleChangeList } from './workspace-cleanup-rule-change-list'

export type WorkspaceCleanupRuleChangeRequest = {
  /** `change`: a setting other than a rule switch, such as the inactive days, widened what is deleted. */
  kind:
    | 'enable'
    | 'change'
    | 'disable-ignored-files'
    | 'discard-local-changes'
    | 'apply'
    | 'include-hidden-worktrees'

  ruleTitle: string
  rows: WorkspaceCleanupPreviewRow[]
  discardAfterDays?: number
  disableIgnoredFiles?: boolean
}

/** Reviews newly eligible workspaces or removing ignored-file protection before saving. */
export function WorkspaceCleanupRuleChangeDialog({
  request,
  onCancel,
  onConfirm,
  onCloseAutoFocus
}: {
  request: WorkspaceCleanupRuleChangeRequest | null
  onCancel: () => void
  onConfirm: (keep: WorkspaceCleanupPreviewRow[]) => Promise<void>
  /** Lets the page hand focus back to the control that started the change. */
  onCloseAutoFocus?: (event: Event) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set())
  const [confirming, setConfirming] = useState(false)
  // The last request stays on screen while the dialog animates out.
  const [shownRequest, setShownRequest] = useState(request)
  if (request && request !== shownRequest) {
    setShownRequest(request)
    setKept(new Set())
  }
  const rows = shownRequest?.rows ?? []
  const discarding = shownRequest?.kind === 'discard-local-changes'
  const applying = shownRequest?.kind === 'apply'
  const disablingProtection = shownRequest?.kind === 'disable-ignored-files' || discarding
  const enabling = shownRequest?.kind === 'enable'
  const heldFolders = new Set(
    rows
      .filter((row) => row.folderKey && kept.has(workspaceCleanupRowKey(row)))
      .map((row) => row.folderKey)
  )
  const deleted = rows.filter(
    (row) =>
      !kept.has(workspaceCleanupRowKey(row)) &&
      !(row.folderKey !== undefined && heldFolders.has(row.folderKey))
  )
  const deletedBytes = deleted.reduce((sum, row) => sum + (row.sizeBytes ?? 0), 0)

  const toggleKeep = (row: WorkspaceCleanupPreviewRow): void => {
    setKept((previous) => {
      const next = new Set(previous)
      if (!next.delete(workspaceCleanupRowKey(row))) {
        next.add(workspaceCleanupRowKey(row))
      }
      return next
    })
  }

  const confirm = (): void => {
    setConfirming(true)
    void onConfirm(rows.filter((row) => kept.has(workspaceCleanupRowKey(row)))).finally(() =>
      setConfirming(false)
    )
  }

  return (
    <Dialog
      open={request !== null}
      // Pins may already be written; backing out mid-confirm would leave the change half done.
      onOpenChange={(open) => (!open && !confirming ? onCancel() : undefined)}
    >
      <DialogContent
        surface="security"
        size="flush"
        onCloseAutoFocus={onCloseAutoFocus}
        {...(disablingProtection
          ? { 'aria-describedby': 'cleanup-protection-risk cleanup-protection-consequences' }
          : {})}
        showCloseButton={!confirming}
        className="overflow-hidden sm:max-w-xl"
      >
        <div className="px-5 pt-5 pb-3">
          <DialogHeader className="text-left">
            <DialogTitle>
              {discarding
                ? t(
                    'components.settings.workspaceCleanup.discard.title',
                    'Allow discarding abandoned local changes?'
                  )
                : applying
                  ? t(
                      'components.settings.workspaceCleanup.draft.reviewTitle',
                      'Apply cleanup rules?'
                    )
                  : disablingProtection
                    ? t(
                        'components.settings.workspaceCleanup.disableIgnoredFiles.title',
                        'Turn off ignored-file protection?'
                      )
                    : enabling
                      ? t(
                          'components.settings.workspaceCleanup.enable.title',
                          'Turn on {{rule}}?',
                          {
                            rule: shownRequest?.ruleTitle ?? ''
                          }
                        )
                      : t('components.settings.workspaceCleanup.change.title', 'Change {{rule}}?', {
                          rule: shownRequest?.ruleTitle ?? ''
                        })}
            </DialogTitle>
            {disablingProtection ? (
              <p id="cleanup-protection-risk" className="text-sm text-muted-foreground">
                {discarding
                  ? t(
                      'components.settings.workspaceCleanup.discard.description',
                      'After {{days}} days of inactivity, cleanup may permanently discard uncommitted and untracked files. Local branches are retained, but these files cannot be recovered. This also applies to future cleanup runs.',
                      { days: shownRequest?.discardAfterDays ?? '' }
                    )
                  : t(
                      'components.settings.workspaceCleanup.disableIgnoredFiles.description',
                      'For projects using these cleanup rules, ignored files will no longer prevent automatic cleanup. Files such as .env and local config may be deleted and cannot be recovered.'
                    )}
                {discarding && shownRequest?.disableIgnoredFiles ? (
                  <>
                    {' '}
                    {t(
                      'components.settings.workspaceCleanup.disableIgnoredFiles.description',
                      'For projects using these cleanup rules, ignored files will no longer prevent automatic cleanup. Files such as .env and local config may be deleted and cannot be recovered.'
                    )}
                  </>
                ) : null}
              </p>
            ) : null}
            {!disablingProtection || rows.length > 0 ? (
              <DialogDescription
                {...(disablingProtection ? { id: 'cleanup-protection-consequences' } : {})}
              >
                {applying || disablingProtection
                  ? t(
                      'components.settings.workspaceCleanup.draft.reviewDescription',
                      '{{count}} workspaces match these rules right now. The host will recheck protections before removing eligible workspaces on its next cleanup run.',
                      {
                        count: rows.length,
                        defaultValue_one:
                          '1 workspace matches these rules right now. The host will recheck protections before removing it on its next cleanup run.'
                      }
                    )
                  : enabling
                    ? t(
                        'components.settings.workspaceCleanup.enable.description',
                        "{{count}} workspaces match right now. They'll be deleted a few seconds after you turn this on.",
                        {
                          count: rows.length,
                          defaultValue_one:
                            "1 workspace matches right now. It'll be deleted a few seconds after you turn this on."
                        }
                      )
                    : t(
                        'components.settings.workspaceCleanup.change.description',
                        "This change makes {{count}} more workspaces match right now. They'll be deleted a few seconds after you apply it.",
                        {
                          count: rows.length,
                          defaultValue_one:
                            "This change makes 1 more workspace match right now. It'll be deleted a few seconds after you apply it."
                        }
                      )}
              </DialogDescription>
            ) : (
              <DialogDescription
                {...(disablingProtection ? { id: 'cleanup-protection-consequences' } : {})}
              >
                {t(
                  'components.settings.workspaceCleanup.disableIgnoredFiles.noMatches',
                  'No additional workspaces match right now. This setting affects future cleanup in projects using these rules.'
                )}
              </DialogDescription>
            )}
          </DialogHeader>
        </div>
        {rows.length > 0 ? (
          <div className="space-y-2.5 px-5 pb-4">
            <p id="cleanup-pin-note" className="text-xs text-muted-foreground">
              {t(
                'components.settings.workspaceCleanup.pinAndKeep.description',
                'Selected workspaces will be pinned when you confirm. Pinned workspaces are excluded from automatic cleanup until you unpin them.'
              )}
            </p>
            <WorkspaceCleanupRuleChangeList
              rows={rows}
              kept={kept}
              heldFolders={heldFolders}
              confirming={confirming}
              onToggleKeep={toggleKeep}
            />
          </div>
        ) : null}
        <div className="bg-muted/30">
          <DialogFooter variant="bar" className="items-center">
            {rows.length > 0 ? (
              <p className="mr-auto whitespace-nowrap text-xs tabular-nums text-muted-foreground">
                {t(
                  'components.settings.workspaceCleanup.enable.summary',
                  '{{count}} will be deleted',
                  { count: deleted.length }
                )}
                {deletedBytes > 0 ? ` · ${formatBytes(deletedBytes)}` : null}
              </p>
            ) : null}
            <Button variant="ghost" onClick={onCancel} disabled={confirming}>
              {t('components.settings.workspaceCleanup.enable.cancel', 'Cancel')}
            </Button>
            <Button
              variant={disablingProtection ? 'destructive' : 'default'}
              onClick={confirm}
              disabled={confirming}
            >
              {discarding
                ? t(
                    'components.settings.workspaceCleanup.discard.confirm',
                    'Allow discarding local changes'
                  )
                : disablingProtection
                  ? t(
                      'components.settings.workspaceCleanup.disableIgnoredFiles.turnOff',
                      'Turn off protection'
                    )
                  : enabling
                    ? t('components.settings.workspaceCleanup.enable.turnOn', 'Turn on')
                    : t('components.settings.workspaceCleanup.change.apply', 'Apply')}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  )
}
