import React from 'react'
import { Link, MoreHorizontal, Pause, Pencil, Play, ShieldCheck, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ContextMenuItem, ContextMenuSeparator } from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { preloadAutomationsEditorDialog } from '../LazyAutomationsPageEditorDialog'
import type { BulkAutomationSelectionSummary } from './automation-bulk-selection'
import type { AutomationListRow } from './automation-list-row-identity'

export function MenuRunItem({
  disabled,
  disabledReason,
  label,
  onSelect
}: {
  disabled: boolean
  disabledReason?: string
  label: string
  onSelect: () => void
}): React.JSX.Element {
  const item = (
    <ContextMenuItem
      disabled={disabled}
      onSelect={(event) => {
        if (disabled) {
          event.preventDefault()
          return
        }
        onSelect()
      }}
    >
      <Play className="size-3.5" />
      <span className="min-w-0 truncate">{label}</span>
    </ContextMenuItem>
  )
  // Disabled items ignore pointer events; put explanatory titles on a wrapper.
  return disabledReason ? <div title={disabledReason}>{item}</div> : item
}

export function MenuItem({
  disabled,
  icon,
  label,
  onSelect,
  variant
}: {
  disabled?: boolean
  icon: React.ReactNode
  label: string
  onSelect: () => void
  variant?: 'destructive'
}): React.JSX.Element {
  return (
    <ContextMenuItem disabled={disabled} variant={variant} onSelect={onSelect}>
      {icon}
      {label}
    </ContextMenuItem>
  )
}

export function MenuSeparator(): React.JSX.Element {
  return <ContextMenuSeparator />
}

export function BulkContextMenuItems({
  totalCount,
  summary,
  disabled,
  onSetEnabled,
  onDelete
}: {
  totalCount: number
  summary: BulkAutomationSelectionSummary
  disabled: boolean
  onSetEnabled: (rows: readonly AutomationListRow[], enabled: boolean) => void
  onDelete: (rows: readonly AutomationListRow[]) => void
}): React.JSX.Element {
  const t = useTranslate()
  const deleteCount = summary.deletableRows.length > 0 ? summary.deletableRows.length : totalCount
  return (
    <>
      {summary.pausableRows.length > 0 ? (
        <MenuItem
          disabled={disabled}
          icon={<Pause className="size-3.5" />}
          label={t('automations.bulk.pauseCount', 'Pause {{count}} automations', {
            count: summary.pausableRows.length,
            defaultValue_one: 'Pause {{count}} automation'
          })}
          onSelect={() => onSetEnabled(summary.pausableRows, false)}
        />
      ) : null}
      {summary.resumableRows.length > 0 ? (
        <MenuItem
          disabled={disabled}
          icon={<Play className="size-3.5" />}
          label={t('automations.bulk.resumeCount', 'Resume {{count}} automations', {
            count: summary.resumableRows.length,
            defaultValue_one: 'Resume {{count}} automation'
          })}
          onSelect={() => onSetEnabled(summary.resumableRows, true)}
        />
      ) : null}
      {summary.pausableRows.length > 0 || summary.resumableRows.length > 0 ? (
        <MenuSeparator />
      ) : null}
      <MenuItem
        disabled={summary.deletableRows.length === 0 || disabled}
        icon={<Trash2 className="size-3.5" />}
        label={t('automations.bulk.deleteCount', 'Delete {{count}} automations', {
          count: deleteCount,
          defaultValue_one: 'Delete {{count}} automation'
        })}
        variant="destructive"
        onSelect={() => onDelete(summary.deletableRows)}
      />
    </>
  )
}

export function AutomationListRowDropdownMenu({
  enabled,
  canRunNow,
  runUnavailableMessage,
  canEdit,
  canToggle,
  canDelete,
  copyUrl,
  hasReviewSetup,
  onRunNow,
  onEdit,
  onToggle,
  onReviewSetup,
  onDelete
}: {
  enabled: boolean
  canRunNow: boolean
  runUnavailableMessage: string | null
  canEdit: boolean
  canToggle: boolean
  canDelete: boolean
  copyUrl: (() => void) | null
  hasReviewSetup: boolean
  onRunNow: () => void
  onEdit: () => void
  onToggle: () => void
  onReviewSetup: () => void
  onDelete: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const dropdownRunItem = (
    <DropdownMenuItem
      disabled={!canRunNow}
      onSelect={() => {
        if (canRunNow) {
          onRunNow()
        }
      }}
    >
      <Play className="size-3.5" />
      <span className="min-w-0 truncate">
        {runUnavailableMessage ??
          t('auto.components.automations.AutomationsPage.2faecab10b', 'Run Now')}
      </span>
    </DropdownMenuItem>
  )
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-toolbar"
          className="justify-self-end"
          aria-label={t(
            'auto.components.automations.AutomationListLocalRows.c92c9463c6',
            'Automation actions'
          )}
          onPointerEnter={preloadAutomationsEditorDialog}
          onFocus={preloadAutomationsEditorDialog}
          onClick={(event) => event.stopPropagation()}
        >
          <MoreHorizontal className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        {runUnavailableMessage ? (
          <div title={runUnavailableMessage}>{dropdownRunItem}</div>
        ) : (
          dropdownRunItem
        )}
        <DropdownMenuItem disabled={!canEdit} onSelect={onEdit}>
          <Pencil className="size-3.5" />
          {t('auto.components.automations.AutomationsPage.f4612e3f78', 'Edit')}
        </DropdownMenuItem>
        {copyUrl ? (
          <DropdownMenuItem onSelect={copyUrl}>
            <Link className="size-3.5" />
            {t('bots.webhooks.copyUrl', 'Copy URL')}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem disabled={!canToggle} onSelect={onToggle}>
          {enabled ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
          {enabled
            ? t('auto.components.automations.AutomationsPage.b457436d6a', 'Pause')
            : t('auto.components.automations.AutomationsPage.376631ef2b', 'Resume')}
        </DropdownMenuItem>
        {hasReviewSetup ? (
          <DropdownMenuItem onSelect={onReviewSetup}>
            <ShieldCheck className="size-3.5" />
            {t('automations.setupTrust.reviewAction', 'Review setup')}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" disabled={!canDelete} onSelect={onDelete}>
          <Trash2 className="size-3.5" />
          {t('auto.components.automations.AutomationsPage.15e0bfb13b', 'Delete')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
