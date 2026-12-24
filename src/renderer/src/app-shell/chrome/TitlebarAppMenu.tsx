import { useEffect, useRef, useState, type Ref } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { useComposedRefs } from 'radix-ui/internal'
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
  AppMenuClick,
  AppMenuItem,
  AppMenuStep
} from '../../../../preload/api/window-ui/ui-window-api'

function renderItems(
  items: AppMenuItem[],
  path: AppMenuStep[],
  onChoose: (click: AppMenuClick) => void
): React.JSX.Element[] {
  return items.map((item, index) => {
    const itemPath = [...path, { index, label: item.label, id: item.id }]
    const key = JSON.stringify(itemPath)
    if (item.type === 'separator') {
      return <DropdownMenuSeparator key={key} />
    }
    if (item.submenu) {
      return (
        <DropdownMenuSub key={key}>
          <DropdownMenuSubTrigger disabled={!item.enabled}>{item.label}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent scrollable>
            {renderItems(item.submenu, itemPath, onChoose)}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )
    }
    const content = (
      <>
        {item.label}
        {item.accelerator ? <DropdownMenuShortcut>{item.accelerator}</DropdownMenuShortcut> : null}
      </>
    )
    // Not onSelect: Radix's select event carries no modifier keys.
    const onClick = ({ ctrlKey, shiftKey }: React.MouseEvent): void =>
      onChoose({ path: itemPath, ctrlKey, shiftKey })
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

/** Windows/Linux "⋯" button: the native application menu as a themed dropdown. */
export function TitlebarAppMenu({
  buttonRef
}: {
  buttonRef: Ref<HTMLButtonElement>
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('auto.App.8b0b8eb54f', 'Application menu')
  const [open, setOpen] = useState(false)
  /** Null while main's menu loads. */
  const [items, setItems] = useState<AppMenuItem[] | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const composedButtonRef = useComposedRefs(buttonRef, triggerRef)
  const paneFocusRef = useRef<HTMLElement | null>(null)
  const chosenRef = useRef<AppMenuClick | null>(null)
  const leftByOutsideRef = useRef(false)
  const loading = open && items === null

  // With no menu on screen yet, Radix can't see Escape or a press elsewhere dismiss it.
  useEffect(() => {
    if (!loading) {
      return
    }
    const listening = new AbortController()
    const options = { capture: true, signal: listening.signal }
    window.addEventListener(
      'pointerdown',
      (event) => {
        // A second press on the button closes through its own toggle.
        if (triggerRef.current && !event.composedPath().includes(triggerRef.current)) {
          setOpen(false)
        }
      },
      options
    )
    window.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Escape') {
          setOpen(false)
        }
      },
      options
    )
    return () => listening.abort()
  }, [loading])

  const onOpenChange = (next: boolean): void => {
    setOpen(next)
    if (!next) {
      return
    }
    // The press keeps pane focus, so Edit items (undo, paste…) can land back there.
    paneFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    // Reopening mid exit-animation skips onCloseAutoFocus; drop that choice rather than run it later.
    chosenRef.current = null
    leftByOutsideRef.current = false
    setItems(null)
    void window.api.ui.getAppMenu().then(setItems, () => setOpen(false))
  }

  return (
    <DropdownMenu modal={false} open={open} onOpenChange={onOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button
              className="titlebar-icon-button"
              ref={composedButtonRef}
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
      {items?.length ? (
        <DropdownMenuContent
          align="start"
          onInteractOutside={({ detail }) => {
            // A second press on the button only dismisses the menu, so the pane still gets focus back.
            const { target } = detail.originalEvent
            leftByOutsideRef.current =
              !(target instanceof Node) || !triggerRef.current?.contains(target)
          }}
          onCloseAutoFocus={(event) => {
            const chosen = chosenRef.current
            chosenRef.current = null
            if (!chosen && leftByOutsideRef.current) {
              return
            }
            event.preventDefault()
            if (paneFocusRef.current?.isConnected) {
              paneFocusRef.current.focus({ preventScroll: true })
            }
            // Activate only after focus is back on the pane the item acts on.
            if (chosen) {
              window.api.ui.activateAppMenuItem(chosen)
            }
          }}
        >
          {renderItems(items, [], (click) => {
            chosenRef.current = click
          })}
        </DropdownMenuContent>
      ) : null}
    </DropdownMenu>
  )
}
