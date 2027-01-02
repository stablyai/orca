import React from 'react'
import { CircleAlert } from 'lucide-react'
import { isIntegrationCredentialDecryptionError } from '#shared/secure-storage/integration-credential-errors'
import { hasUsableLinearAccess } from '#shared/linear/linear-usable-access'
import { Button } from '@/components/ui/button'
import { CommandGroup, CommandItem, CommandList } from '@/components/ui/command'
import { TaskPageGitHubBlockedBadge } from '@/components/task-page/github/listing/task-page-github-blocked-badge'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { getSmartWorkspaceNameModes } from './smart-workspace-localized-options'
import { translateSmartWorkspaceEmptyHint } from './smart-workspace-empty-hint'
import { RowIcon, RowLabel, RowMeta } from './smart-workspace-source-row-content'
import type { RowEntry } from '@/lib/workspace/creation/smart-workspace-name-field-model'
import type { WorkItemSourceSearch } from './use-work-item-source-search'

/** The rows already come source by source, so this never changes the order the arrow keys follow. */
function groupBySource(rows: readonly RowEntry[]): { kind: RowEntry['kind']; rows: RowEntry[] }[] {
  const groups = new Map<RowEntry['kind'], RowEntry[]>()
  for (const row of rows) {
    const group = groups.get(row.kind)
    if (group) {
      group.push(row)
    } else {
      groups.set(row.kind, [row])
    }
  }
  return [...groups].map(([kind, rowsOfKind]) => ({ kind, rows: rowsOfKind }))
}

function sourceGroupHeading(kind: RowEntry['kind'], t: Translate): string | undefined {
  return kind === 'branch'
    ? t('workspace.sourceSearch.branches', 'Branches')
    : getSmartWorkspaceNameModes(t).find(({ id }) => id === kind)?.label
}

const LOADING_ROW_WIDTHS = ['w-1/2', 'w-2/5', 'w-3/5', 'w-1/3']

type SourceLoadingRows = {
  label: string
  /** How many rows these stand in for, so the list keeps its height. */
  replaces?: number
}

/** Result rows before their text arrives; held back so a quick search shows none. */
function LoadingRows({ label, replaces }: SourceLoadingRows): React.JSX.Element {
  return (
    <div
      className={cn(
        'animate-in p-1.5 fade-in-0 motion-reduce:duration-0',
        replaces === undefined && 'fill-mode-backwards delay-150'
      )}
    >
      <div
        role="status"
        className="flex h-8 items-center gap-2.5 px-2 text-[13px] font-medium text-foreground"
      >
        <LoadingSpinner className="size-3.5 shrink-0" />
        <span className="truncate">{label}</span>
      </div>
      {Array.from({ length: Math.min((replaces ?? 5) - 1, 8) }, (_, index) => (
        <div
          key={index}
          aria-hidden="true"
          className="flex h-8 animate-pulse items-center gap-2.5 px-2 motion-reduce:animate-none"
        >
          <div className="size-3.5 shrink-0 rounded-full bg-muted-foreground/15" />
          <div
            className={cn(
              'h-2.5 rounded bg-muted-foreground/15',
              LOADING_ROW_WIDTHS[index % LOADING_ROW_WIDTHS.length]
            )}
          />
          <div className="ml-auto h-2.5 w-16 shrink-0 rounded bg-muted-foreground/15" />
        </div>
      ))}
    </div>
  )
}

// oxlint-disable-next-line max-lines-per-function, complexity -- the dialog and the start page draw one result list, whose rows share keyboard state.
export function SmartWorkspaceSourceResultList({
  model,
  listRef,
  onSelect,
  isLinked,
  rowDetail,
  beforeResults,
  emptyHint,
  emptyState,
  loadingRows,
  startPage = false,
  fillsPanel = false,
  isRowDisabled,
  focusBehavior,
  retryButtonRef,
  returnFocusRef
}: {
  model: Pick<
    WorkItemSourceSearch,
    | 'mode'
    | 'mrStateFilters'
    | 'mrStateFilter'
    | 'setMrStateFilter'
    | 'typedTextActionRow'
    | 'jiraSource'
    | 'loading'
    | 'searchResultRows'
    | 'linearStatusChecked'
    | 'linearStatus'
    | 'linearReadError'
    | 'showJiraSiteContext'
    | 'jiraConnectionStatus'
    | 'reserveLinearLoadingResults'
    | 'showLinearUrlLoadingFeedback'
    | 'failedSources'
  >
  listRef?: React.Ref<HTMLDivElement>
  onSelect: (row: RowEntry) => void
  isLinked?: (row: RowEntry) => boolean
  /** Told apart at the row's end, where titles alone would not. */
  rowDetail?: (row: RowEntry) => string | null
  beforeResults?: React.ReactNode
  emptyHint?: string
  /** Replaces the hint, and lays itself out. */
  emptyState?: React.ReactNode
  loadingRows?: SourceLoadingRows
  /** The list has a set height, which a message without rows centers in. */
  fillsPanel?: boolean
  startPage?: boolean
  isRowDisabled?: (row: RowEntry) => boolean
  focusBehavior?: 'page'
  retryButtonRef?: React.Ref<HTMLButtonElement>
  returnFocusRef?: React.RefObject<HTMLInputElement | null>
}): React.JSX.Element {
  const t = useTranslate()
  const {
    mode,
    mrStateFilters,
    mrStateFilter,
    setMrStateFilter,
    typedTextActionRow,
    jiraSource,
    loading,
    searchResultRows,
    linearStatusChecked,
    linearStatus,
    showJiraSiteContext,
    jiraConnectionStatus,
    reserveLinearLoadingResults,
    showLinearUrlLoadingFeedback,
    linearReadError,
    failedSources
  } = model
  const linearUsable = hasUsableLinearAccess(linearStatus)
  // Why: only the Linear tab speaks for Linear; Smart lists what the other sources return.
  const visibleLinearReadError = mode === 'linear' && linearUsable ? linearReadError : null
  const credentialError =
    visibleLinearReadError && isIntegrationCredentialDecryptionError(visibleLinearReadError)
  const failedSourceLabels = failedSources.length
    ? getSmartWorkspaceNameModes(t)
        .filter(({ id }) => failedSources.some((source) => source.mode === id))
        .map(({ label }) => label)
        .join(', ')
    : ''
  const linearDisconnected = mode === 'linear' && linearStatusChecked && !linearUsable
  const centersMessage = fillsPanel && searchResultRows.length === 0
  const groups = startPage
    ? groupBySource(searchResultRows)
    : [{ kind: undefined, rows: searchResultRows }]
  const variant = startPage ? 'search' : undefined
  const selection = startPage ? 'subtle' : 'palette'
  const density = startPage ? 'search' : 'workspace'
  const focusInput = () => returnFocusRef?.current?.focus({ preventScroll: true })
  return (
    <>
      {mode === 'gitlab' ? (
        <div
          className={cn(
            'flex shrink-0 items-center gap-1 border-b border-border/40 py-1.5',
            startPage ? 'px-1.5' : 'px-2'
          )}
          onMouseDown={(e) => e.preventDefault()}
        >
          {mrStateFilters.map(({ id, label }) => (
            <Button
              key={id}
              type="button"
              variant={mrStateFilter === id ? 'secondary' : 'ghost'}
              size="xs"
              onClick={() => setMrStateFilter(id)}
            >
              {label}
            </Button>
          ))}
        </div>
      ) : null}
      <CommandList
        ref={listRef}
        variant={variant}
        className={cn(
          '!max-h-none min-h-0 flex-1',
          startPage && '@container/sources',
          centersMessage &&
            '[&>[cmdk-list-sizer]]:flex [&>[cmdk-list-sizer]]:min-h-full [&>[cmdk-list-sizer]]:flex-col'
        )}
        data-focus-behavior={focusBehavior}
      >
        {beforeResults}
        {typedTextActionRow ? (
          <div
            className="sticky top-0 z-10 border-b border-border/40 bg-popover p-1"
            onMouseDown={(event) => event.preventDefault()}
          >
            <CommandItem
              selection={selection}
              key={typedTextActionRow.value}
              value={typedTextActionRow.value}
              onSelect={() => onSelect(typedTextActionRow)}
              density={density}

              emphasis={
                typedTextActionRow.kind === 'use-name' ||
                typedTextActionRow.kind === 'create-branch'
                  ? 'pinned'
                  : 'default'
              }
            >
              <RowIcon row={typedTextActionRow} />
              <RowLabel row={typedTextActionRow} />
            </CommandItem>
          </div>
        ) : null}
        {visibleLinearReadError && !jiraSource.intent && !loading ? (
          <div
            role="status"
            aria-live="polite"
            className={cn(
              'px-3 text-center text-xs',
              searchResultRows.length > 0 ? 'py-2' : 'py-6'
            )}
          >
            {credentialError ? (
              <>
                <p className="font-medium text-foreground">
                  {t(
                    'auto.components.new.workspace.SmartWorkspaceNameField.linearLoginUnreadableTitle',
                    'Reconnect Linear'
                  )}
                </p>
                <p className="mt-0.5 text-muted-foreground">
                  {t(
                    'auto.components.new.workspace.SmartWorkspaceNameField.linearLoginUnreadableBody',
                    'Unable to read saved Linear login. Reconnect it in Settings.'
                  )}
                </p>
              </>
            ) : (
              <p className="text-muted-foreground">{visibleLinearReadError}</p>
            )}
          </div>
        ) : null}
        {failedSourceLabels ? (
          <div
            className={cn(
              'flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground',
              centersMessage
                ? 'flex-1 flex-col justify-center gap-3 py-4 text-center text-[13px] font-medium text-foreground'
                : 'justify-between'
            )}
            role="status"
          >
            {centersMessage ? <CircleAlert className="size-5 text-muted-foreground" /> : null}
            <span>
              {t('workspace.sourceSearch.failed', 'Could not search {{value0}}.', {
                value0: failedSourceLabels
              })}
            </span>
            <Button
              ref={retryButtonRef}
              type="button"
              variant="outline"
              size="xs"
              onMouseDown={(event) => event.preventDefault()}
              onKeyDown={(event) => {
                // cmdk must leave Enter to the button, and the popover must return focus to the input.
                if (event.key === 'Enter') {
                  event.stopPropagation()
                }
                if (event.key === 'Tab' && retryButtonRef) {
                  event.stopPropagation()
                  if (event.shiftKey) {
                    event.preventDefault()
                  }
                  focusInput()
                }
              }}
              onClick={() => {
                focusInput()
                for (const source of failedSources) {
                  source.retry()
                }
              }}
            >
              {t('common.retry', 'Retry')}
            </Button>
          </div>
        ) : null}
        {jiraSource.errorKind ? null : reserveLinearLoadingResults ? (
          <div
            aria-hidden="true"
            className={cn('space-y-1 p-1', !showLinearUrlLoadingFeedback && 'invisible')}
          >
            {[0, 1, 2].map((index) => (
              <div
                key={index}
                className={cn(
                  'h-8 rounded bg-muted/40',
                  showLinearUrlLoadingFeedback && 'animate-pulse'
                )}
              />
            ))}
          </div>
        ) : loading && searchResultRows.length === 0 && !failedSourceLabels ? (
          loadingRows ? (
            <LoadingRows {...loadingRows} />
          ) : (
            <div className="space-y-1 p-1">
              {[0, 1, 2].map((index) => (
                <div key={index} className="h-8 animate-pulse rounded bg-muted/40" />
              ))}
            </div>
          )
        ) : searchResultRows.length === 0 &&
          !typedTextActionRow &&
          !visibleLinearReadError &&
          !failedSourceLabels ? (
          emptyState && !jiraSource.intent && !linearDisconnected ? (
            emptyState
          ) : (
            <div className="px-3 py-6 text-center text-xs text-muted-foreground">
              {jiraSource.intent
                ? null
                : linearDisconnected
                  ? t(
                      'auto.components.new.workspace.SmartWorkspaceNameField.3e8bb1176a',
                      'Connect Linear in Settings to search issues.'
                    )
                  : (emptyHint ?? translateSmartWorkspaceEmptyHint(mode))}
            </div>
          )
        ) : searchResultRows.length > 0 ? (
          groups.map(({ kind, rows }) => (
            <CommandGroup
              key={kind ?? 'results'}
              heading={kind && groups.length > 1 ? sourceGroupHeading(kind, t) : undefined}
              variant={variant}
            >
              {rows.map((row) => (
                <CommandItem
                  selection={selection}
                  key={row.value}
                  value={row.value}
                  disabled={isLinked?.(row) || isRowDisabled?.(row)}
                  onSelect={() => onSelect(row)}
                  density={density}
                >
                  <RowIcon row={row} startPage={startPage} />
                  <RowLabel
                    startPage={startPage}
                    row={row}
                    jiraSite={
                      showJiraSiteContext && row.kind === 'jira'
                        ? (jiraConnectionStatus?.sites?.find(
                            (site) => site.id === row.issue.siteId
                          ) ?? null)
                        : null
                    }
                    showJiraSiteContext={showJiraSiteContext}
                  />
                  {row.kind === 'github' ? <TaskPageGitHubBlockedBadge item={row.item} /> : null}
                  {startPage ? <RowMeta row={row} /> : null}
                  {rowDetail ? (
                    <span className="ml-auto max-w-1/2 shrink-0 truncate pl-2 text-xs text-muted-foreground">
                      {rowDetail(row)}
                    </span>
                  ) : null}
                  {isLinked?.(row) ? (
                    <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                      {t('workspace.links.linkedResult', 'Linked')}
                    </span>
                  ) : null}
                </CommandItem>
              ))}
            </CommandGroup>
          ))
        ) : null}
      </CommandList>
    </>
  )
}
