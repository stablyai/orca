import { useState } from 'react'
import { ChevronDown, ChevronRight, Eye, Loader2 } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { formatBytes } from '../../../../../shared/text/format-bytes'
import type { WorkspaceCleanupPreviewRow } from '../../../../../shared/workspace-cleanup/workspace-cleanup-run'
import { Collapse } from '@/components/ui/collapse'
import { Label } from '../../ui/label'
import { workspaceCleanupRowKey } from './workspace-cleanup-workspace-line'

export type WorkspaceCleanupRuleMatches = {
  rows: WorkspaceCleanupPreviewRow[]
  sizeBytes: number
}

export type WorkspaceCleanupReadyPreview = {
  matches: WorkspaceCleanupRuleMatches
  version: number
}

type WorkspaceCleanupRuleRowCardProps = {
  label: React.ReactNode
  ruleTitle: string
  description: string
  control: React.ReactNode
  enabled: boolean
  canPreview: boolean
  previewDisabled: boolean
  checking: boolean
  checkFailed: boolean
  errorId?: string
  onRetry: () => void
  onPreview: () => void
  matches?: WorkspaceCleanupRuleMatches
  readyPreview?: WorkspaceCleanupReadyPreview
}

/** Single cleanup rule row with pure switch column and Option A inline disclosure well. */
export function WorkspaceCleanupRuleRowCard({
  label,
  ruleTitle,
  description,
  control,
  enabled,
  canPreview,
  previewDisabled,
  checking,
  checkFailed,
  errorId,
  onRetry,
  onPreview,
  matches,
  readyPreview
}: WorkspaceCleanupRuleRowCardProps): React.JSX.Element {
  const t = useTranslate()
  const activeMatches = enabled ? matches : readyPreview?.matches
  const dryRun = !enabled && readyPreview !== undefined
  const hasDisclosure = dryRun || (enabled && (activeMatches?.rows.length ?? 0) > 0)
  const resetKey = enabled ? 'enabled' : `preview:${readyPreview?.version ?? 0}`
  const [openState, setOpenState] = useState<{ key: string; open: boolean }>({
    key: resetKey,
    open: dryRun
  })
  if (openState.key !== resetKey) {
    setOpenState({ key: resetKey, open: dryRun })
  }
  const open = hasDisclosure && openState.open
  const count = activeMatches?.rows.length ?? 0
  const sizeBytes = activeMatches?.sizeBytes ?? 0
  const formattedSize = sizeBytes > 0 ? formatBytes(sizeBytes) : null

  const countSummary =
    formattedSize !== null
      ? t(
          'components.settings.workspaceCleanup.rules.workspaceCountWithSize',
          '{{count}} workspaces · {{size}}',
          {
            count,
            size: formattedSize,
            defaultValue_one: '1 workspace · {{size}}'
          }
        )
      : t('components.settings.workspaceCleanup.rules.workspaceCount', '{{count}} workspaces', {
          count,
          defaultValue_one: '1 workspace'
        })

  const collapsedLabel =
    formattedSize !== null
      ? t(
          'components.settings.workspaceCleanup.rules.matchingNowWithSize',
          '{{count}} matching now · {{size}}',
          { count, size: formattedSize }
        )
      : t('components.settings.workspaceCleanup.rules.matchingNow', '{{count}} matching now', {
          count
        })

  const expandedLabel =
    formattedSize !== null
      ? t(
          'components.settings.workspaceCleanup.rules.workspaceCountWithSizeHide',
          '{{count}} workspaces · {{size}} · Hide',
          {
            count,
            size: formattedSize,
            defaultValue_one: '1 workspace · {{size}} · Hide'
          }
        )
      : t(
          'components.settings.workspaceCleanup.rules.workspaceCountHide',
          '{{count}} workspaces · Hide',
          {
            count,
            defaultValue_one: '1 workspace · Hide'
          }
        )

  return (
    <div data-settings-row="" className="py-3">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 grow basis-32 space-y-1">
          <Label className="select-text">{label}</Label>
          <p className="select-text text-xs text-muted-foreground">{description}</p>
          {checking ? (
            <div
              role="status"
              className="mt-1.5 inline-flex items-center gap-1.5 text-xs text-foreground"
            >
              <Loader2
                className="size-3 shrink-0 animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
              {t(
                'components.settings.workspaceCleanup.rules.checking',
                'Checking which workspaces match…'
              )}
            </div>
          ) : checkFailed ? (
            <p id={errorId} role="alert" className="mt-1.5 text-xs text-destructive">
              {t(
                'components.settings.workspaceCleanup.rules.checkFailed',
                "Couldn't check which workspaces match."
              )}{' '}
              <button
                type="button"
                onClick={onRetry}
                className="font-medium underline decoration-destructive/50 underline-offset-4 hover:decoration-destructive"
              >
                {t('components.settings.workspaceCleanup.retry', 'Try again')}
              </button>
            </p>
          ) : hasDisclosure ? (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpenState((prev) => ({ key: resetKey, open: !prev.open }))}
              className={cn(
                'mt-1.5 inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium tabular-nums ring-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
                open
                  ? 'bg-muted/70 text-foreground ring-border'
                  : 'bg-muted/40 text-muted-foreground ring-border/60 hover:bg-muted/70 hover:text-foreground'
              )}
            >
              {open ? (
                <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
              )}
              <span>{open ? expandedLabel : collapsedLabel}</span>
            </button>
          ) : canPreview ? (
            <button
              type="button"
              disabled={previewDisabled}
              aria-label={t(
                'components.settings.workspaceCleanup.rules.previewRuleAria',
                'Preview {{rule}}',
                { rule: ruleTitle }
              )}
              onClick={onPreview}
              className="mt-1.5 inline-flex items-center gap-1.5 rounded-md bg-muted/40 px-2 py-1 text-xs font-medium text-muted-foreground ring-1 ring-border/60 transition-colors hover:bg-muted/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-50"
            >
              <Eye className="size-3.5 shrink-0" aria-hidden="true" />
              {t('components.settings.workspaceCleanup.rules.previewMatches', 'Preview matches')}
            </button>
          ) : null}
        </div>
        <div className="max-w-full shrink-0 pt-0.5">{control}</div>
      </div>
      {hasDisclosure && activeMatches ? (
        <Collapse open={open}>
          <div className="mt-2.5 overflow-hidden rounded-lg border border-border/60 bg-muted/35">
            {activeMatches.rows.length === 0 ? (
              <p className="px-3 py-2.5 text-xs text-muted-foreground">
                {t(
                  'components.settings.workspaceCleanup.rules.previewEmpty',
                  'No workspaces match this rule right now.'
                )}
              </p>
            ) : (
              <div>
                {activeMatches.rows.map((row, index) => (
                  <div
                    key={workspaceCleanupRowKey(row)}
                    className={cn(
                      'grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 px-3 py-2 text-xs',
                      index > 0 && 'border-t border-border/50'
                    )}
                  >
                    <span title={row.displayName} className="truncate font-medium text-foreground">
                      {row.displayName}
                    </span>
                    <span title={row.repoName} className="max-w-36 truncate text-muted-foreground">
                      {row.repoName}
                    </span>
                    <span className="text-right tabular-nums text-muted-foreground">
                      {row.sizeBytes !== undefined ? formatBytes(row.sizeBytes) : ''}
                    </span>
                  </div>
                ))}
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 bg-muted/25 px-3 py-1.5 text-2xs text-muted-foreground">
              <span>
                {dryRun
                  ? t(
                      'components.settings.workspaceCleanup.rules.dryRunNote',
                      'Dry run only. Nothing is deleted until you turn this rule on.'
                    )
                  : t(
                      'components.settings.workspaceCleanup.rules.nextRunNote',
                      'Will be removed on the next cleanup run.'
                    )}
              </span>
              <span className="tabular-nums">{countSummary}</span>
            </div>
          </div>
        </Collapse>
      ) : null}
    </div>
  )
}
