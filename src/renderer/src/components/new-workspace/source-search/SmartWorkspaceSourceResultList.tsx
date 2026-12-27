import React from 'react'
import { isIntegrationCredentialDecryptionError } from '../../../../../shared/secure-storage/integration-credential-errors'
import { Button } from '@/components/ui/button'
import { CommandGroup, CommandItem, CommandList } from '@/components/ui/command'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { getSmartWorkspaceNameModes } from './smart-workspace-localized-options'
import { translateSmartWorkspaceEmptyHint } from './smart-workspace-empty-hint'
import { RowIcon, RowLabel, RowMeta } from './smart-workspace-source-row-content'
import type { RowEntry } from '@/lib/workspace/creation/smart-workspace-name-field-model'
import type { WorkItemSourceSearch } from './use-work-item-source-search'

const ROW_CLASS =
  'h-8 gap-2.5 px-2 py-0 data-[selected=true]:bg-foreground/6 dark:data-[selected=true]:bg-foreground/8'
const ROW_GROUP_CLASS =
  'p-1.5 [&:not(:first-child)]:pt-0 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-1.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-2xs [&_[cmdk-group-heading]]:font-medium'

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

export function SmartWorkspaceSourceResultList({
  model,
  listRef,
  onSelect,
  isLinked,
  beforeResults,
  emptyHint,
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
  beforeResults?: React.ReactNode
  emptyHint?: string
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
  // Why: only the Linear tab speaks for Linear; Smart lists what the other sources return.
  const visibleLinearReadError = mode === 'linear' ? linearReadError : null
  const credentialError =
    visibleLinearReadError && isIntegrationCredentialDecryptionError(visibleLinearReadError)
  const failedSourceLabels = failedSources.length
    ? getSmartWorkspaceNameModes(t)
        .filter(({ id }) => failedSources.some((source) => source.mode === id))
        .map(({ label }) => label)
        .join(', ')
    : ''
  const groups = groupBySource(searchResultRows)
  const focusInput = () => returnFocusRef?.current?.focus({ preventScroll: true })
  return (
    <>
      {mode === 'gitlab' ? (
        <div
          className="flex shrink-0 items-center gap-1 border-b border-border/40 px-2 py-1.5"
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
        className="@container/sources !max-h-none min-h-0 flex-1 can-hover:[&:not(:hover)]:[scrollbar-color:transparent_transparent]"
        data-focus-behavior={focusBehavior}
      >
        {beforeResults}
        {typedTextActionRow ? (
          <div
            className="sticky top-0 z-10 border-b border-border/40 bg-popover p-1"
            onMouseDown={(event) => event.preventDefault()}
          >
            <CommandItem
              selection="menu"
              key={typedTextActionRow.value}
              value={typedTextActionRow.value}
              onSelect={() => onSelect(typedTextActionRow)}
              density="menu"
              className={ROW_CLASS}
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
          <div role="status" aria-live="polite" className="px-3 py-6 text-center text-xs">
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
            className="flex items-center justify-between gap-2 px-3 py-2 text-xs text-muted-foreground"
            role="status"
          >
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
          <div className="space-y-1 p-1">
            {[0, 1, 2].map((index) => (
              <div key={index} className="h-8 animate-pulse rounded bg-muted/40" />
            ))}
          </div>
        ) : searchResultRows.length === 0 &&
          !typedTextActionRow &&
          !visibleLinearReadError &&
          !failedSourceLabels ? (
          <div className="px-3 py-6 text-center text-xs text-muted-foreground">
            {jiraSource.intent
              ? null
              : mode === 'linear' && linearStatusChecked && !linearStatus.connected
                ? t(
                    'auto.components.new.workspace.SmartWorkspaceNameField.3e8bb1176a',
                    'Connect Linear in Settings to search issues.'
                  )
                : (emptyHint ?? translateSmartWorkspaceEmptyHint(mode))}
          </div>
        ) : searchResultRows.length > 0 ? (
          groups.map(({ kind, rows }) => (
            <CommandGroup
              key={kind}
              heading={groups.length > 1 ? sourceGroupHeading(kind, t) : undefined}
              className={ROW_GROUP_CLASS}
            >
              {rows.map((row) => (
                <CommandItem
                  selection="menu"
                  key={row.value}
                  value={row.value}
                  disabled={isLinked?.(row) || isRowDisabled?.(row)}
                  onSelect={() => onSelect(row)}
                  density="menu"
                  className={ROW_CLASS}
                >
                  <RowIcon row={row} />
                  <RowLabel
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
                  <RowMeta row={row} />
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
