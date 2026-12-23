import { useState, type MouseEvent } from 'react'
import { useAppStore } from '@/store'
import { createPortal } from 'react-dom'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import type { NativeChatFileLinkContext } from '../../native-chat/links/actions/native-chat-file-link-context'
import type { NativeChatWebLinkSourceResolver } from '../../native-chat/links/actions/use-native-chat-link-actions'
import { nativeChatLinkActions } from '../../native-chat/links/actions/native-chat-link-target-actions'
import { WebLinkMenuItems } from '../../native-chat/links/actions/WebLinkMenuItems'

export function useItemWebMenu(
  context: NativeChatFileLinkContext | undefined,
  resolveWebLinkSource?: NativeChatWebLinkSourceResolver
) {
  const [target, setTarget] = useState<{
    x: number
    y: number
    url: string
    actions: ReturnType<typeof nativeChatLinkActions>
  } | null>(null)
  function onContextMenuCapture(event: MouseEvent<HTMLElement>): void {
    if (!useAppStore.getState().settings?.openLinksInApp) {
      return
    }
    const link =
      event.target instanceof Element
        ? event.target.closest('[data-item-web-url], [data-native-chat-link-href], a[href]')
        : null
    const url =
      link?.getAttribute('data-item-web-url') ??
      link?.getAttribute('data-native-chat-link-href') ??
      link?.getAttribute('href')
    if (!url || !/^https?:\/\//i.test(url) || !URL.canParse(url)) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    const actions = context
      ? nativeChatLinkActions(url, { ...context, resolveWebLinkSource })
      : null
    setTarget({ x: event.clientX, y: event.clientY, url, actions })
  }
  return {
    onContextMenuCapture,
    menu: target && (
      <DropdownMenu
        open
        modal={false}
        onOpenChange={(open) => {
          if (!open) {
            setTarget(null)
          }
        }}
      >
        {createPortal(
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-hidden
              tabIndex={-1}
              className="pointer-events-none fixed size-px opacity-0"
              style={{ left: target.x, top: target.y }}
            />
          </DropdownMenuTrigger>,
          document.body
        )}
        <DropdownMenuContent
          sideOffset={0}
          align="start"
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          <WebLinkMenuItems
            url={target.url}
            openBrowser={target.actions?.openBrowser}
            openExternal={
              target.actions?.primary.external
                ? target.actions.primary.run
                : target.actions?.alternate?.run
            }
          />
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }
}
