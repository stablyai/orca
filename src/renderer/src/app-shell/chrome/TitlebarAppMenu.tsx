import { useRef, useState, type Ref } from 'react'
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
import type { AppMenuItem } from '../../../../preload/api/window-ui/ui-window-api'

function renderItems(
  items: AppMenuItem[],
  path: [number, string][],
  onSelect: (itemPath: [number, string][]) => void
): React.JSX.Element[] {
  return items.map((item, index) => {
    const itemPath: [number, string][] = [...path, [index, item.label]]
    const key = itemPath.join('/')
    if (item.type === 'separator') {
      return <DropdownMenuSeparator key={key} />
    }
    if (item.submenu) {
      return (
        <DropdownMenuSub key={key}>
          <DropdownMenuSubTrigger disabled={!item.enabled}>{item.label}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent scrollable>
            {renderItems(item.submenu, itemPath, onSelect)}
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
    return item.type === 'checkbox' || item.type === 'radio' ? (
      <DropdownMenuCheckboxItem
        key={key}
        checked={item.checked}
        disabled={!item.enabled}
        onSelect={() => onSelect(itemPath)}
      >
        {content}
      </DropdownMenuCheckboxItem>
    ) : (
      <DropdownMenuItem key={key} disabled={!item.enabled} onSelect={() => onSelect(itemPath)}>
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
  const [items, setItems] = useState<AppMenuItem[]>([])
  const paneFocusRef = useRef<HTMLElement | null>(null)
  const selectedRef = useRef<[number, string][] | null>(null)

  const onOpenChange = (next: boolean): void => {
    if (!next) {
      setOpen(false)
      return
    }
    // The press keeps pane focus, so Edit items (undo, paste…) can land back there.
    paneFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    // Reopening mid exit-animation skips onCloseAutoFocus; drop that choice rather than run it later.
    selectedRef.current = null
    // ponytail: a dismissal while this loads is ignored; the menu still opens when it resolves.
    void window.api.ui.getAppMenu().then((menu) => {
      setItems(menu)
      setOpen(menu.length > 0)
    })
  }

  return (
    <DropdownMenu modal={false} open={open} onOpenChange={onOpenChange}>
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
      <DropdownMenuContent
        align="start"
        onCloseAutoFocus={(event) => {
          const selected = selectedRef.current
          selectedRef.current = null
          if (selected) {
            // Activate only after focus is back on the pane the item acts on.
            event.preventDefault()
            paneFocusRef.current?.focus({ preventScroll: true })
            window.api.ui.activateAppMenuItem(selected)
          }
        }}
      >
        {renderItems(items, [], (itemPath) => (selectedRef.current = itemPath))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
