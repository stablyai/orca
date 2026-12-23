import type { RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ArrowDown, ArrowUp, Pin, PinOff } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { formatKeybindingList } from '../../../../shared/keybindings/formatting'
import { stepPinnedModel } from '../../../../shared/settings/agent-pinned-models'
import { focusSetupSearch } from './agent-picker-search-rows'

export type AgentPickerModelPinMenuProps = {
  /** The model and pins at the opening, so the rows hold still while the menu closes. */
  id: string
  pins: readonly string[]
  x: number
  y: number
  open: boolean
  onOpenChange: (open: boolean) => void
  listed: ReadonlySet<string>
  /** Search results are not in pin order, so moves and their keys are off. */
  searching: boolean
  list: RefObject<HTMLElement | null>
  arrange: (id: string, pins: readonly string[]) => void
}

/** Pins, unpins and moves one model of a picker's list. Render it outside that list's Command. */
export function AgentPickerModelPinMenu({
  id,
  pins,
  x,
  y,
  open,
  onOpenChange,
  listed,
  searching,
  list,
  arrange
}: AgentPickerModelPinMenuProps): React.JSX.Element {
  const t = useTranslate()
  const up = stepPinnedModel(pins, listed, id, -1)
  const down = stepPinnedModel(pins, listed, id, 1)
  const last = !down.includes(id)
  const unpinned = pins.filter((pin) => pin !== id)
  const shortcut = (key: 'ArrowUp' | 'ArrowDown') =>
    searching ? null : (
      <DropdownMenuShortcut>
        {formatKeybindingList([`Alt+${key}`], getShortcutPlatform())}
      </DropdownMenuShortcut>
    )
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange} modal={false}>
      {/* Portaled to body: a popover's transform would offset the pointer's viewport position. */}
      {createPortal(
        <DropdownMenuTrigger asChild>
          <button
            aria-hidden
            tabIndex={-1}
            className="pointer-events-none fixed size-px opacity-0"
            style={{ left: x, top: y }}
          />
        </DropdownMenuTrigger>,
        document.body
      )}
      <DropdownMenuContent
        data-model-pin-menu=""
        sideOffset={0}
        align="start"
        // Why: hovered menu rows beneath take focus; that must not dismiss this menu.
        onFocusOutside={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          focusSetupSearch(list.current)
        }}
      >
        {pins.includes(id) ? (
          <>
            <DropdownMenuItem onSelect={() => arrange(id, unpinned)}>
              <PinOff className="size-3.5" />
              {t('agentPicker.unpinModel', 'Unpin')}
              {last ? shortcut('ArrowDown') : null}
            </DropdownMenuItem>
            {searching ? null : (
              <>
                <DropdownMenuItem disabled={up === pins} onSelect={() => arrange(id, up)}>
                  <ArrowUp className="size-3.5" />
                  {t('agentPicker.movePinUp', 'Move up')}
                  {shortcut('ArrowUp')}
                </DropdownMenuItem>
                <DropdownMenuItem disabled={last} onSelect={() => arrange(id, down)}>
                  <ArrowDown className="size-3.5" />
                  {t('agentPicker.movePinDown', 'Move down')}
                  {last ? null : shortcut('ArrowDown')}
                </DropdownMenuItem>
              </>
            )}
          </>
        ) : (
          <DropdownMenuItem disabled={up === pins} onSelect={() => arrange(id, up)}>
            <Pin className="size-3.5" />
            {t('agentPicker.pinModel', 'Pin')}
            {shortcut('ArrowUp')}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
