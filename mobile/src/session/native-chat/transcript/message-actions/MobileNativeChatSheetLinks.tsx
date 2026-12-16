import { useCallback, useContext, useState, type ReactNode } from 'react'
import { BottomDrawerModalHost } from '../../../../components/bottom-drawer/bottom-drawer-modal-host'
import { MarkdownLinkHandlerContext } from '../../../../components/markdown/links/markdown-link-handler'
import { MobileLinkActionSheet } from '../../../../browser/link-open/MobileLinkActionSheet'
import { MobileNativeChatRowOverlaysContext } from './mobile-native-chat-row-overlays'

/** A chat sheet whose links ask in a sheet of their own, in one modal host with it: iOS cannot present
 *  a second native modal over a sibling one. */
export function MobileNativeChatSheetLinks({
  children
}: {
  children: ReactNode
}): React.JSX.Element {
  const { routeLink, openLinkInOrca } = useContext(MobileNativeChatRowOverlaysContext)
  const outer = useContext(MarkdownLinkHandlerContext)
  const [link, setLink] = useState<string | null>(null)
  const openLink = useCallback(
    (url: string) => (routeLink ? routeLink(url, setLink) : outer(url)),
    [routeLink, outer]
  )
  return (
    <BottomDrawerModalHost>
      <MarkdownLinkHandlerContext.Provider value={openLink}>
        {children}
      </MarkdownLinkHandlerContext.Provider>
      {link ? (
        <MobileLinkActionSheet
          url={link}
          onClose={() => setLink(null)}
          openInOrca={openLinkInOrca}
        />
      ) : null}
    </BottomDrawerModalHost>
  )
}
