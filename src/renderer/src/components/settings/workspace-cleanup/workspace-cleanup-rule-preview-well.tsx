import { useState } from 'react'
import { ChevronDown, ChevronRight, Eye, Loader2, Pin } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { formatBytes } from '../../../../../shared/text/format-bytes'
import type { WorkspaceCleanupPreviewRow } from '../../../../../shared/workspace-cleanup/workspace-cleanup-run'
import { Collapse } from '@/components/ui/collapse'
import { Label } from '../../ui/label'
import { SETTINGS_GROUP_SCROLL_ROW_LIMIT } from '../section-layout/SettingsGroup'
import { workspaceCleanupRowKey } from './workspace-cleanup-workspace-line'

export type WorkspaceCleanupRuleMatches = {
  rows: WorkspaceCleanupPreviewRow[]
  sizeBytes: number
}

export type WorkspaceCleanupReadyPreview = {
  matches: WorkspaceCleanupRuleMatches
  version: number
}

export type WorkspaceCleanupWellPinKeep = {
  show: boolean
  eligibleKeys?: ReadonlySet<string>
  kept: ReadonlySet<string>
  heldFolders: ReadonlySet<string>
  disabled: boolean
  onToggle: (row: WorkspaceCleanupPreviewRow) => void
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
  /** Starts the inline match well collapsed when matches are preloaded (setup dialog). */
  startCollapsed?: boolean
  /** Shows the match chip even when count is 0 (setup dialog). */
  alwaysShowChip?: boolean
  /** Optional inline Pin & keep controls for rows of a rule staged to turn on. */
  pinKeep?: WorkspaceCleanupWellPinKeep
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
  readyPreview,
  startCollapsed = false,
  alwaysShowChip = false,
  pinKeep
}: WorkspaceCleanupRuleRowCardProps): React.JSX.Element {
  const t = useTranslate()
  const activeMatches = enabled ? matches : readyPreview?.matches
  const dryRun = !enabled && readyPreview !== undefined
  const hasDisclosure =
    dryRun ||
    (enabled && activeMatches !== undefined && (alwaysShowChip || activeMatches.rows.length > 0))
  const resetKey = startCollapsed
    ? 'preloaded'
    : enabled
      ? 'enabled'
      : `preview:${readyPreview?.version ?? 0}`
  const defaultOpen = startCollapsed ? false : dryRun
  const [openState, setOpenState] = useState<{ key: string; open: boolean }>({
    key: resetKey,
    open: defaultOpen
  })
  if (openState.key !== resetKey) {
    setOpenState({ key: resetKey, open: defaultOpen })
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
          {open ? (
            <div className="mt-2.5 overflow-hidden rounded-lg border border-border/60 bg-muted/35">
              {activeMatches.rows.length === 0 ? (
                <p className="px-3 py-2.5 text-xs text-muted-foreground">
                  {t(
                    'components.settings.workspaceCleanup.rules.previewEmpty',
                    'No workspaces match this rule right now.'
                  )}
                </p>
              ) : (
                // Past five matches they scroll above the footer, at about five and a half rows.
                <div
                  className={cn(
                    count > SETTINGS_GROUP_SCROLL_ROW_LIMIT && [
                      'scrollbar-sleek scrollbar-sleek-persistent overflow-y-auto overscroll-contain',
                      pinKeep?.show ? 'max-h-[16.75rem]' : 'max-h-[11.25rem]'
                    ]
                  )}
                >
                  {activeMatches.rows.map((row, index) => {
                    const rowKey = workspaceCleanupRowKey(row)
                    const canPin = Boolean(
                      pinKeep?.show && (!pinKeep.eligibleKeys || pinKeep.eligibleKeys.has(rowKey))
                    )
                    const pinned = canPin && Boolean(pinKeep?.kept.has(rowKey))
                    const held =
                      canPin &&
                      (pinned || Boolean(row.folderKey && pinKeep?.heldFolders.has(row.folderKey)))
                    return (
                      <div
                        key={rowKey}
                        className={cn(
                          'grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 px-3 py-2 text-xs',
                          index > 0 && 'border-t border-border/50'
                        )}
                      >
                        <div className={cn('min-w-0', !canPin && 'contents')}>
                          <div
                            title={row.displayName}
                            className={cn(
                              'truncate font-medium',
                              held ? 'text-muted-foreground' : 'text-foreground'
                            )}
                          >
                            {row.displayName}
                          </div>
                          <div
                            title={row.repoName}
                            className={cn('truncate text-muted-foreground', !canPin && 'max-w-36')}
                          >
                            {row.repoName}
                          </div>
                        </div>
                        <span
                          className={cn(
                            'text-right tabular-nums',
                            held
                              ? 'text-muted-foreground/60 line-through decoration-muted-foreground/60'
                              : 'text-muted-foreground'
                          )}
                        >
                          {row.sizeBytes !== undefined ? formatBytes(row.sizeBytes) : ''}
                        </span>
                        {canPin && pinKeep ? (
                          <div className="flex min-w-24 shrink-0 justify-end">
                            {!pinned && held ? (
                              <span className="text-right text-xs text-muted-foreground">
                                {t(
                                  'components.settings.workspaceCleanup.pinAndKeep.keptWithFolder',
                                  'Kept with folder'
                                )}
                              </span>
                            ) : (
                              <button
                                type="button"
                                aria-pressed={pinned}
                                aria-label={t(
                                  'components.settings.workspaceCleanup.pinAndKeep.named',
                                  'Pin and keep {{name}}',
                                  { name: row.displayName }
                                )}
                                title={t(
                                  'components.settings.workspaceCleanup.pinAndKeep.description',
                                  'Selected workspaces will be pinned when you confirm. Pinned workspaces are excluded from automatic cleanup until you unpin them.'
                                )}
                                disabled={pinKeep.disabled}
                                onClick={() => pinKeep.onToggle(row)}
                                className={cn(
                                  'inline-flex min-w-24 items-center justify-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-50',
                                  pinned
                                    ? 'border-status-success-border bg-status-success-background text-status-success hover:bg-status-success-background/80'
                                    : 'border-border bg-background/70 text-foreground hover:bg-accent hover:text-accent-foreground'
                                )}
                              >
                                <Pin
                                  className={cn('size-3 shrink-0', pinned && 'fill-current')}
                                  aria-hidden="true"
                                />
                                {pinned
                                  ? t(
                                      'components.settings.workspaceCleanup.pinAndKeep.pinned',
                                      'Pinned'
                                    )
                                  : t(
                                      'components.settings.workspaceCleanup.pinAndKeep.short',
                                      'Pin & keep'
                                    )}
                              </button>
                            )}
                          </div>
                        ) : null}
                      </div>
                    )
                  })}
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
          ) : null}
        </Collapse>
      ) : null}
    </div>
  )
}
