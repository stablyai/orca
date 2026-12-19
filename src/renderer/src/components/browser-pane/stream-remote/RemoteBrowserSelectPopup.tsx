import { memo } from 'react'
import * as SelectPrimitive from 'radix-ui/select'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel } from '@/components/ui/select'
import { restoreFocusOnClose } from '@/lib/overlay-interaction/overlay-focus-ownership'
import {
  groupRemoteSelectPopupOptions,
  type RemoteSelectPopupGroup,
  type RemoteSelectPopupState
} from './remote-browser-select-popup-model'

/** The page's <select> list, drawn under the select box since the frame cannot show it. */
export const RemoteBrowserSelectPopup = memo(function RemoteBrowserSelectPopup({
  popup,
  onChoose,
  onDismiss,
  onReturnFocus
}: {
  popup: RemoteSelectPopupState
  onChoose: (popup: RemoteSelectPopupState, index: number) => void
  onDismiss: () => void
  onReturnFocus: () => void
}): React.JSX.Element {
  return (
    <Select
      open
      value={popup.selectedIndex >= 0 ? String(popup.selectedIndex) : undefined}
      onValueChange={(value) => onChoose(popup, Number(value))}
      onOpenChange={(open) => {
        if (!open) {
          onDismiss()
        }
      }}
    >
      {/* An unstyled anchor over the page's own select box, which the frame already draws. */}
      <SelectPrimitive.Trigger
        aria-hidden
        tabIndex={-1}
        className="pointer-events-none fixed opacity-0"
        style={popup.clientRect}
      />
      <SelectContent
        data-testid="remote-browser-select-popup"
        aria-label={popup.label || undefined}
        position="popper"
        side="bottom"
        align="start"
        onCloseAutoFocus={(event) => restoreFocusOnClose(event, onReturnFocus)}
        // Tab leaves the list, as natively; the next Tab moves focus in the page.
        onKeyDown={(event) => {
          if (event.key === 'Tab') {
            event.preventDefault()
            onDismiss()
          }
        }}
      >
        {groupRemoteSelectPopupOptions(popup.options).map((group) =>
          group.label === null ? (
            group.options.map((option) => <RemoteSelectOption key={option.index} option={option} />)
          ) : (
            <SelectGroup key={group.options[0]?.index}>
              <SelectLabel>{group.label}</SelectLabel>
              {group.options.map((option) => (
                <RemoteSelectOption key={option.index} option={option} />
              ))}
            </SelectGroup>
          )
        )}
      </SelectContent>
    </Select>
  )
})

function RemoteSelectOption({
  option
}: {
  option: RemoteSelectPopupGroup['options'][number]
}): React.JSX.Element {
  return (
    <SelectItem value={String(option.index)} disabled={option.disabled}>
      {/* An empty option still takes a row natively. */}
      {option.label || ' '}
    </SelectItem>
  )
}
