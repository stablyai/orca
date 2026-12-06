import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Ban, MoreHorizontal, Plus } from 'lucide-react'
import type { KeybindingActionId } from '../../../../../shared/keybindings/types'
import { cn } from '../../../lib/class-names'
import { Button } from '../../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '../../ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import type { ResetOutcome } from '../../reset-with-undo/reset-undo-toast'
import { ShortcutRemoveButton } from './ShortcutRemoveButton'
import { ShortcutResetButton } from './ShortcutResetButton'
import { useTranslate } from '@/i18n/use-translate'

type ShortcutRowActionButtonsProps = {
  actionId: KeybindingActionId
  title: string
  clearOnly: boolean
  dashboardOffStatusId: string
  dashboardOffLabel: string
  canAppend: boolean
  modified: boolean
  canDisable: boolean
  isMulti: boolean
  onAppend: () => void
  onResetAction: (actionId: KeybindingActionId, button: HTMLButtonElement) => ResetOutcome
  onDisable: () => void
  onRemoveBindingAt: (actionId: KeybindingActionId, index: number) => void
}

export function ShortcutRowActionButtons({
  actionId,
  title,
  clearOnly,
  dashboardOffStatusId,
  dashboardOffLabel,
  canAppend,
  modified,
  canDisable,
  isMulti,
  onAppend,
  onResetAction,
  onDisable,
  onRemoveBindingAt
}: ShortcutRowActionButtonsProps): React.JSX.Element | null {
  const t = useTranslate()
  if (!canAppend && !modified && !canDisable && !isMulti) {
    return null
  }

  return (
    <div
      data-shortcut-wide-actions=""
      className={cn(
        'flex shrink-0 items-center gap-0.5 empty:hidden',
        !clearOnly &&
          'transition-opacity can-hover:pointer-events-none can-hover:opacity-0 can-hover:group-hover/shortcut:pointer-events-auto can-hover:group-hover/shortcut:opacity-100 can-hover:group-focus-within/shortcut:pointer-events-auto can-hover:group-focus-within/shortcut:opacity-100 @max-[416px]/shortcut-row:hidden'
      )}
    >
      {canAppend ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              aria-label={t(
                'auto.components.settings.ShortcutCommandBlock.a0e2ef0e61',
                'Add another shortcut for {{value0}}',
                { value0: title }
              )}
              onClick={onAppend}
            >
              <Plus className="size-3" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {t('auto.components.settings.ShortcutCommandBlock.245c83af24', 'Add another shortcut')}
          </TooltipContent>
        </Tooltip>
      ) : null}
      {modified ? (
        <ShortcutResetButton
          actionId={actionId}
          title={title}
          clearOnly={clearOnly}
          dashboardOffStatusId={dashboardOffStatusId}
          dashboardOffLabel={dashboardOffLabel}
          onResetAction={onResetAction}
        />
      ) : null}
      {canDisable ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost-muted-destructive"
              size="icon-xs"
              aria-label={t(
                'auto.components.settings.ShortcutCommandBlock.a799f90f82',
                'Disable {{value0}}',
                { value0: title }
              )}
              onClick={onDisable}
            >
              <Ban className="size-3" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {t('auto.components.settings.ShortcutCommandBlock.25e6e76618', 'Disable shortcut')}
          </TooltipContent>
        </Tooltip>
      ) : null}
      {isMulti ? (
        <ShortcutRemoveButton
          actionId={actionId}
          title={title}
          bindingIndex={0}
          onRemove={onRemoveBindingAt}
        />
      ) : null}
    </div>
  )
}

const SHORTCUT_ROW_NARROW_BREAKPOINT_PX = 416

type ShortcutRowMenuActionId = 'append' | 'reset' | 'disable' | 'remove'

type ShortcutRowMenuAction = {
  id: ShortcutRowMenuActionId
  label: string
}

type ShortcutRowActionsMenuProps = {
  title: string
  hasBinding: boolean
  canAppend: boolean
  canReset: boolean
  canDisable: boolean
  canRemove: boolean
  onAppend: () => void
  onReset: (button: HTMLButtonElement) => void
  onDisable: () => void
  onRemove: () => void
  onMenuOpen?: () => void
  onWideCloseFocus?: () => void
}

export function ShortcutRowActionsMenu({
  title,
  hasBinding,
  canAppend,
  canReset,
  canDisable,
  canRemove,
  onAppend,
  onReset,
  onDisable,
  onRemove,
  onMenuOpen,
  onWideCloseFocus
}: ShortcutRowActionsMenuProps): React.JSX.Element | null {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const triggerWrapperRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const pendingFocusTransferRef = useRef(false)
  const wideClosePendingRef = useRef(false)

  useEffect(() => {
    if (!open || typeof ResizeObserver === 'undefined') {
      return
    }
    const wrapper = triggerWrapperRef.current
    const container = wrapper?.closest('.group\\/shortcut')?.parentElement ?? wrapper?.parentElement
    if (!wrapper || !container) {
      return
    }
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width
      const isWide =
        (width !== undefined && width > SHORTCUT_ROW_NARROW_BREAKPOINT_PX) ||
        getComputedStyle(wrapper).display === 'none'
      if (isWide) {
        wideClosePendingRef.current = true
        setOpen(false)
      }
    })
    observer.observe(container)
    return () => observer.disconnect()
  }, [open])

  const handleOpenChange = useCallback(
    (nextOpen: boolean): void => {
      setOpen(nextOpen)
      if (nextOpen) {
        pendingFocusTransferRef.current = false
        wideClosePendingRef.current = false
        onMenuOpen?.()
      }
    },
    [onMenuOpen]
  )

  const handleCloseAutoFocus = useCallback(
    (event: Event): void => {
      // Appending a shortcut focuses the new recorder slot; don't pull focus back to the trigger.
      if (pendingFocusTransferRef.current) {
        pendingFocusTransferRef.current = false
        event.preventDefault()
        return
      }
      if (wideClosePendingRef.current) {
        wideClosePendingRef.current = false
        event.preventDefault()
        onWideCloseFocus?.()
      }
    },
    [onWideCloseFocus]
  )

  const handleSelectAction = useCallback(
    (actionId: ShortcutRowMenuActionId): void => {
      if (actionId === 'append') {
        pendingFocusTransferRef.current = true
        onAppend()
        return
      }
      if (actionId === 'reset') {
        if (triggerRef.current) {
          onReset(triggerRef.current)
        }
        return
      }
      if (actionId === 'disable') {
        onDisable()
        return
      }
      onRemove()
    },
    [onAppend, onDisable, onRemove, onReset]
  )

  const items: ShortcutRowMenuAction[] = []
  if (canAppend) {
    items.push({
      id: 'append',
      label: t('auto.components.settings.ShortcutCommandBlock.245c83af24', 'Add another shortcut')
    })
  }
  if (canReset) {
    items.push({
      id: 'reset',
      label: t('auto.components.settings.ShortcutCommandBlock.9b02917027', 'Reset to default')
    })
  }
  if (canDisable) {
    items.push({
      id: 'disable',
      label: t('auto.components.settings.ShortcutCommandBlock.25e6e76618', 'Disable shortcut')
    })
  }
  if (canRemove) {
    items.push({
      id: 'remove',
      label: t('auto.components.settings.ShortcutRemoveButton.2a9588b1c2', 'Remove this binding')
    })
  }

  if (items.length === 0) {
    return null
  }

  return (
    <div
      ref={triggerWrapperRef}
      className={cn(
        'hidden shrink-0 transition-opacity @max-[416px]/shortcut-row:inline-flex can-hover:pointer-events-none can-hover:opacity-0 can-hover:group-hover/shortcut:pointer-events-auto can-hover:group-hover/shortcut:opacity-100 can-hover:group-focus-within/shortcut:pointer-events-auto can-hover:group-focus-within/shortcut:opacity-100 has-[[data-state=open]]:pointer-events-auto has-[[data-state=open]]:opacity-100',
        hasBinding && 'mt-0.5'
      )}
    >
      <DropdownMenu modal={false} open={open} onOpenChange={handleOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={triggerRef}
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            aria-label={t(
              'auto.components.skills.SkillRow.skillActions',
              'Actions for {{value0}}',
              { value0: title }
            )}
          >
            <MoreHorizontal className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" onCloseAutoFocus={handleCloseAutoFocus}>
          {items.map((action) => (
            <DropdownMenuItem key={action.id} onSelect={() => handleSelectAction(action.id)}>
              {action.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
