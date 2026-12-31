import React from 'react'
import { Pause, Play, Trash2 } from 'lucide-react'
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import type { AutomationRowAction } from '../hosts/automation-captured-owner'
import type { AutomationListRow } from './automation-list-row-identity'

const NAMES_SHOWN = 5

/** The row menu when right-clicking inside a selection of two or more, as in the Bots sidebar. */
export function AutomationBatchContextMenuContent({
  rows,
  allows,
  onSetEnabled,
  onDelete,
  onClearSelection
}: {
  rows: readonly AutomationListRow[]
  allows: (row: AutomationListRow, action: AutomationRowAction) => boolean
  onSetEnabled: (rows: readonly AutomationListRow[], enabled: boolean) => void
  onDelete: (rows: readonly AutomationListRow[]) => void
  onClearSelection: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const toggleable = rows.filter((row) => allows(row, 'toggle'))
  const active = toggleable.filter((row) => row.automation.enabled)
  const paused = toggleable.filter((row) => !row.automation.enabled)
  const deletable = rows.filter((row) => allows(row, 'delete'))

  const confirmDelete = async (): Promise<void> => {
    onClearSelection()
    const count = deletable.length
    const confirmed = await confirm({
      title: t('automations.batch.deleteTitle', 'Delete {{count}} automations?', {
        count,
        defaultValue_one: 'Delete {{count}} automation?'
      }),
      description: t(
        'automations.batch.deleteDescription',
        'Deletes their run history. Workspaces stay.'
      ),
      details: (
        <ul className="list-disc space-y-1 pl-4 text-xs text-foreground">
          {deletable.slice(0, NAMES_SHOWN).map((row) => (
            <li key={row.key} className="break-words">
              {row.automation.name}
            </li>
          ))}
          {count > NAMES_SHOWN ? (
            <li className="list-none text-muted-foreground">
              {t('automations.batch.more', 'and {{count}} more', { count: count - NAMES_SHOWN })}
            </li>
          ) : null}
        </ul>
      ),
      confirmLabel: t('automations.batch.deleteConfirm', 'Delete {{count}} automations', {
        count,
        defaultValue_one: 'Delete {{count}} automation'
      }),
      confirmVariant: 'destructive'
    })
    if (confirmed) {
      onDelete(deletable)
    }
  }

  return (
    <ContextMenuContent className="w-56">
      <ContextMenuLabel>
        {t('bots.items.selected', '{{count}} selected', { count: rows.length })}
      </ContextMenuLabel>
      <ContextMenuSeparator />
      {active.length > 0 || toggleable.length === 0 ? (
        <ContextMenuItem
          disabled={active.length === 0}
          onSelect={() => {
            onClearSelection()
            onSetEnabled(active, false)
          }}
        >
          <Pause className="size-3.5" />
          {t('automations.batch.pause', 'Pause {{count}} Automations', {
            count: active.length,
            defaultValue_one: 'Pause {{count}} Automation'
          })}
        </ContextMenuItem>
      ) : null}
      {paused.length > 0 ? (
        <ContextMenuItem
          onSelect={() => {
            onClearSelection()
            onSetEnabled(paused, true)
          }}
        >
          <Play className="size-3.5" />
          {t('automations.batch.resume', 'Resume {{count}} Automations', {
            count: paused.length,
            defaultValue_one: 'Resume {{count}} Automation'
          })}
        </ContextMenuItem>
      ) : null}
      <ContextMenuSeparator />
      <ContextMenuItem
        variant="destructive"
        disabled={deletable.length === 0}
        onSelect={() => void confirmDelete()}
      >
        <Trash2 className="size-3.5" />
        {t('automations.batch.delete', 'Delete {{count}} Automations…', {
          count: deletable.length,
          defaultValue_one: 'Delete {{count}} Automation…'
        })}
      </ContextMenuItem>
    </ContextMenuContent>
  )
}
