import { useEffect, useRef, useState, type Ref } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import type {
  AppMenuActivation,
  AppMenuSnapshot,
  AppMenuSnapshotItem
} from '../../../../shared/app-lifecycle/windows/app-menu-snapshot'

function AppMenuItems({
  items,
  path,
  onActivate
}: {
  items: readonly AppMenuSnapshotItem[]
  path: readonly number[]
  onActivate: (activation: Omit<AppMenuActivation, 'generation'>) => void
}): React.JSX.Element[] {
  return items.map((item, index) => {
    // The path is the item's identity: activation resolves it against the native menu.
    const itemPath = [...path, index]
    const key = itemPath.join('.')
    if (item.type === 'separator') {
      return <DropdownMenuSeparator key={key} />
    }
    if (item.type === 'submenu') {
      return (
        <DropdownMenuSub key={key}>
          <DropdownMenuSubTrigger disabled={!item.enabled}>{item.label}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent scrollable>
            <AppMenuItems items={item.submenu ?? []} path={itemPath} onActivate={onActivate} />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )
    }
    // Keyboard activation also arrives as a click, so this covers both.
    const onClick = item.enabled
      ? () => onActivate({ path: itemPath, label: item.label })
      : undefined
    const content = (
      <>
        {item.label}
        {item.accelerator ? <DropdownMenuShortcut>{item.accelerator}</DropdownMenuShortcut> : null}
      </>
    )
    return item.type === 'checkbox' || item.type === 'radio' ? (
      <DropdownMenuCheckboxItem
        key={key}
        checked={item.checked}
        disabled={!item.enabled}
        onClick={onClick}
      >
        {content}
      </DropdownMenuCheckboxItem>
    ) : (
      <DropdownMenuItem key={key} disabled={!item.enabled} onClick={onClick}>
        {content}
      </DropdownMenuItem>
    )
  })
}

/** Windows/Linux "⋯" button: the native application menu, rendered as a themed dropdown. */
export function TitlebarAppMenu({
  buttonRef
}: {
  buttonRef: Ref<HTMLButtonElement>
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('auto.App.8b0b8eb54f', 'Application menu')
  const [open, setOpen] = useState(false)
  const [snapshot, setSnapshot] = useState<AppMenuSnapshot>({ generation: 0, items: [] })
  const restoreFocusRef = useRef<HTMLElement | null>(null)
  const pendingRef = useRef<AppMenuActivation | null>(null)
  const escapedRef = useRef(false)
  // Bumped on every open, close and dismissal while loading, so a late snapshot cannot reopen the menu.
  const openRequestRef = useRef(0)
  const loadingRef = useRef(false)
  const detachDismissListenersRef = useRef<(() => void) | null>(null)

  // Restores pane focus, then runs the chosen item; runs once per selection, on close or on a quick reopen.
  const finalizeSelection = (event?: Event): void => {
    const target = restoreFocusRef.current
    restoreFocusRef.current = null
    const pending = pendingRef.current
    pendingRef.current = null
    // An outside click that dismissed the menu keeps whatever focus it chose.
    if ((pending || escapedRef.current) && target?.isConnected && target !== document.body) {
      event?.preventDefault()
      target.focus({ preventScroll: true })
    }
    if (pending) {
      window.api.ui.activateAppMenuItem(pending)
    }
  }

  // Attached synchronously with the open request, so a dismissal before the snapshot arrives also counts.
  const attachDismissListeners = (): void => {
    if (detachDismissListenersRef.current) {
      return
    }
    const cancelLoading = (): void => {
      if (loadingRef.current) {
        loadingRef.current = false
        openRequestRef.current++
      }
    }
    // Window capture runs before Radix's document-level Escape handler closes the menu (submenus included).
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        escapedRef.current = true
        cancelLoading()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('pointerdown', cancelLoading, true)
    detachDismissListenersRef.current = () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('pointerdown', cancelLoading, true)
      detachDismissListenersRef.current = null
    }
  }

  useEffect(() => () => detachDismissListenersRef.current?.(), [])

  const handleOpenChange = (next: boolean): void => {
    const request = ++openRequestRef.current
    if (!next) {
      loadingRef.current = false
      detachDismissListenersRef.current?.()
      setOpen(false)
      return
    }
    // Reopening during the exit animation keeps Content mounted, so its close callback would not run yet.
    finalizeSelection()
    // The press keeps pane focus; Edit actions (undo, cut, paste…) must land back there.
    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    escapedRef.current = false
    loadingRef.current = true
    attachDismissListeners()
    // Snapshot on every open: the native menu is rebuilt when checkboxes and window state change.
    void window.api.ui.getAppMenu().then((next) => {
      if (request !== openRequestRef.current) {
        return
      }
      loadingRef.current = false
      setSnapshot(next)
      setOpen(next.items.length > 0)
    })
  }

  return (
    <DropdownMenu modal={false} open={open} onOpenChange={handleOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button
              className="titlebar-icon-button"
              ref={buttonRef}
              aria-label={label}
              {...keepPaneFocusPressProps}
            >
              <MoreHorizontal size={14} />
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {label}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="start" onCloseAutoFocus={finalizeSelection}>
        <AppMenuItems
          items={snapshot.items}
          path={[]}
          onActivate={(activation) => {
            pendingRef.current = { ...activation, generation: snapshot.generation }
          }}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
