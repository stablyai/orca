import { useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import { BottomDrawerModalHost } from '../../../../components/bottom-drawer/bottom-drawer-modal-host'
import { MarkdownLinkHandlerContext } from '../../../../components/markdown/links/markdown-link-handler'
import { MobileLinkActionSheet } from '../../../../browser/link-open/MobileLinkActionSheet'
import { MobileNativeChatRowOverlaysContext } from './mobile-native-chat-row-overlays'
import {
  MobileNativeChatOpenFileContext,
  useMobileNativeChatOpenFile
} from '../../links/mobile-native-chat-open-file-context'

/** A chat sheet whose links ask in a sheet of their own, in one modal host with it: iOS cannot present
 *  a second native modal over a sibling one. A file link closes the sheet first, so its preview shows. */
export function MobileNativeChatSheetLinks({
  onClose,
  children
}: {
  onClose: () => void
  children: ReactNode
}): React.JSX.Element {
  const { routeLink, openLinkInOrca } = useContext(MobileNativeChatRowOverlaysContext)
  const outer = useContext(MarkdownLinkHandlerContext)
  const [link, setLink] = useState<string | null>(null)
  const openLink = useCallback(
    (url: string) => (routeLink ? routeLink(url, setLink) : outer(url)),
    [routeLink, outer]
  )
  const outerOpenFile = useMobileNativeChatOpenFile()
  const openFile = useMemo(
    () =>
      outerOpenFile
        ? (path: string) => {
            onClose()
            outerOpenFile(path)
          }
        : undefined,
    [outerOpenFile, onClose]
  )
  return (
    <BottomDrawerModalHost>
      <MarkdownLinkHandlerContext.Provider value={openLink}>
        <MobileNativeChatOpenFileContext.Provider value={openFile}>
          {children}
        </MobileNativeChatOpenFileContext.Provider>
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
