import { useCallback, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { useListMultiSelection } from '@/lib/list-interaction/use-list-multi-selection'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import {
  buildResourcePtyRows,
  groupResourcePtyRows,
  type ResourcePtyRow
} from './resource-pty-view-model'
import { ResourcePtyList } from './ResourcePtyList'
import type { useResourceSessionInventory } from '../inventory/use-resource-session-inventory'
import { canEndResourcePty, type useResourcePtyActions } from './use-resource-pty-actions'
import { RESOURCE_LIST_CLS } from '../popover/resource-usage-metrics'
import { cn } from '@/lib/class-names'

const EMPTY_PTY_ROWS: ReturnType<typeof buildResourcePtyRows> = []
const ptyRowKey = (row: ResourcePtyRow): string => row.identity

type Props = Omit<Parameters<typeof buildResourcePtyRows>[0], 'sessions'> & {
  active: boolean
  inventory: ReturnType<typeof useResourceSessionInventory>
  actions: ReturnType<typeof useResourcePtyActions>
  onNavigate: (tabId: string, paneKey: string | null) => void
}

export function ResourcePtyPanel({
  active,
  inventory,
  actions,
  onNavigate,
  bindings,
  worktrees,
  repos,
  projectGroups,
  runtimePaneTitlesByTabId,
  activityStamps
}: Props) {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const getScope = useCallback(() => panelRef.current, [])
  const { sessions } = inventory.sessionInventory
  const { end: endPty } = actions
  const rows = useMemo(
    () =>
      active
        ? buildResourcePtyRows({
            bindings,
            worktrees,
            repos,
            projectGroups,
            runtimePaneTitlesByTabId,
            activityStamps,
            sessions
          })
        : EMPTY_PTY_ROWS,
    [
      active,
      sessions,
      bindings,
      worktrees,
      repos,
      projectGroups,
      runtimePaneTitlesByTabId,
      activityStamps
    ]
  )
  const groups = useMemo(() => groupResourcePtyRows(rows), [rows])
  const selectableRows = useMemo(
    () =>
      inventory.sessionsError || inventory.rereading
        ? EMPTY_PTY_ROWS
        : rows.filter((row) => canEndResourcePty(row) && !actions.ending.has(row.identity)),
    [rows, inventory.sessionsError, inventory.rereading, actions.ending]
  )
  const selection = useListMultiSelection({ items: selectableRows, getKey: ptyRowKey, getScope })
  const allSelected =
    selectableRows.length > 0 && selection.selectedKeys.size === selectableRows.length
  const unbound = useMemo(
    () => rows.reduce((count, row) => count + Number(row.binding === 'unbound'), 0),
    [rows]
  )
  const focusBodyBeforeEnd = useCallback(
    (source: Element | null) => {
      if (
        !active ||
        !scrollElement?.isConnected ||
        !source?.contains(scrollElement.ownerDocument.activeElement) ||
        !panelRef.current?.contains(source) ||
        scrollElement.getClientRects().length === 0 ||
        getComputedStyle(scrollElement).visibility !== 'visible' ||
        scrollElement.closest('[aria-hidden="true"], [inert]')
      ) {
        return
      }
      scrollElement.focus({ preventScroll: true })
    },
    [active, scrollElement]
  )
  const end = useCallback(
    (row: ResourcePtyRow) => {
      const focusedRow =
        panelRef.current?.ownerDocument.activeElement?.closest('[data-resource-pty-row]')
      focusBodyBeforeEnd(
        focusedRow?.getAttribute('data-resource-pty-row') === row.identity ? focusedRow : null
      )
      endPty(row)
    },
    [endPty, focusBodyBeforeEnd]
  )
  const observedTime =
    inventory.observedAt === null
      ? null
      : new Date(inventory.observedAt).toLocaleTimeString(intlLocale)
  const observedLabel =
    observedTime === null
      ? undefined
      : t('resourceManager.pty.observedTime', 'Last observed {{time}}', { time: observedTime })
  return (
    <div ref={panelRef} className="flex h-full min-h-0 flex-col">
      {/* Why: one summary line, then a select-all row styled like the Resources column header. */}
      <div className="flex h-8 shrink-0 items-center gap-2 px-3 text-2xs text-muted-foreground">
        <span
          className="min-w-0 flex-1 truncate"
          title={
            inventory.observedAt === null
              ? undefined
              : t('resourceManager.pty.localOwnedCount', '{{count}} Orca PTYs on this computer', {
                  count: sessions.length,
                  defaultValue_one: '{{count}} Orca PTY on this computer'
                })
          }
        >
          {inventory.observedAt === null
            ? t('resourceManager.pty.thisComputer', 'This computer')
            : t('resourceManager.pty.localOwnedCountShort', '{{count}} Orca PTYs', {
                count: sessions.length,
                defaultValue_one: '{{count}} Orca PTY'
              })}
          {inventory.observedAt !== null && unbound > 0 && (
            <span>
              {' · '}
              {t('resourceManager.pty.withoutTab', '{{count}} without a tab', {
                count: unbound
              })}
            </span>
          )}
        </span>
        {observedTime !== null && (
          <span className="shrink-0 tabular-nums" title={observedLabel}>
            <span className="sr-only">{observedLabel}</span>
            <span aria-hidden>{observedTime}</span>
          </span>
        )}
      </div>
      {rows.length > 0 && (
        <div className="flex h-7 shrink-0 items-center gap-1.5 border-b border-border px-3 text-2xs text-muted-foreground">
          <label className="flex min-w-0 flex-1 items-center gap-1.5">
            <Checkbox
              size="sm"
              aria-label={t('resourceManager.pty.selectAll', 'Select all terminals')}
              checked={
                allSelected ? true : selection.selectedKeys.size > 0 ? 'indeterminate' : false
              }
              disabled={selectableRows.length === 0}
              onCheckedChange={() => selection.setAllSelected(!allSelected)}
            />
            <span className="truncate">
              {t('resourceManager.pty.selectAllShort', 'Select all')}
            </span>
          </label>
          {/* Why: shown only with a selection, so an unusable action doesn't sit greyed out. */}
          {selection.selectedItems.length > 0 && (
            <Button
              variant="ghost-destructive"
              size="xs"
              className="-mr-2 shrink-0"
              onClick={(event) => {
                const focusedRow =
                  event.currentTarget.ownerDocument.activeElement?.closest(
                    '[data-resource-pty-row]'
                  )
                focusBodyBeforeEnd(
                  selection.selectedKeys.has(
                    focusedRow?.getAttribute('data-resource-pty-row') ?? ''
                  )
                    ? (focusedRow ?? null)
                    : event.currentTarget
                )
                void actions.endMany(selection.selectedItems)
              }}
            >
              {t('resourceManager.pty.endSelected', 'End selected ({{count}})', {
                count: selection.selectedItems.length
              })}
            </Button>
          )}
        </div>
      )}
      {inventory.sessionsError && (
        <div role="alert" className="shrink-0 px-3 py-1.5 text-2xs text-destructive">
          {t(
            'resourceManager.pty.failed',
            'Unverifiable: local terminals could not be refreshed. Last-observed terminals are shown.'
          )}{' '}
          <Button variant="link" size="xs" onClick={() => void inventory.refreshSessions()}>
            {t('resourceManager.pty.retry', 'Retry')}
          </Button>
        </div>
      )}
      <div
        ref={setScrollElement}
        data-resource-pty-body
        tabIndex={-1}
        className={cn(
          'min-h-0 flex-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
          RESOURCE_LIST_CLS
        )}
      >
        {inventory.observedAt === null && !inventory.sessionsError && (
          <p role="status" className="px-2 py-1.5 text-xs text-muted-foreground">
            {t('resourceManager.pty.loading', 'Loading terminals…')}
          </p>
        )}
        {inventory.observedAt !== null && sessions.length === 0 && (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">
            {t('resourceManager.pty.noLocalOrcaPtys', 'No local Orca PTYs')}
          </p>
        )}
        <ResourcePtyList
          groups={groups}
          scrollElement={scrollElement}
          observedAt={inventory.observedAt}
          unverifiable={inventory.sessionsError || inventory.rereading}
          ending={actions.ending}
          errors={actions.errors}
          selected={selection.selectedKeys}
          onSelect={selection.toggleSelection}
          onEnd={end}
          onNavigate={onNavigate}
        />
      </div>
    </div>
  )
}
