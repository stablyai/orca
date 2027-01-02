import { useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import { BottomDrawerModalHost } from '../../../../components/bottom-drawer/bottom-drawer-modal-host'
import { MarkdownLinkHandlerContext } from '../../../../components/markdown/links/markdown-link-handler'
import { MobileLinkActionSheet } from '../../../../browser/link-open/MobileLinkActionSheet'
import { MobileNativeChatVisualBesideSheetContext } from '../../visual/mobile-native-chat-visual-context'
import { MobileNativeChatRowOverlaysContext } from './mobile-native-chat-row-overlays'
import {
  MobileNativeChatOpenFileContext,
  useMobileNativeChatOpenFile
} from '../../links/mobile-native-chat-open-file-context'

/** A chat sheet whose links ask, and whose pages open full screen, in a sheet of their own, in one modal host with it: iOS cannot present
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
  const [beside, setBeside] = useState<((done: () => void) => ReactNode) | null>(null)
  // A function in state needs the updater form.
  const drawBeside = useCallback(
    (draw: (done: () => void) => ReactNode) => setBeside(() => draw),
    []
  )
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
          <MobileNativeChatVisualBesideSheetContext.Provider value={drawBeside}>
            {children}
          </MobileNativeChatVisualBesideSheetContext.Provider>
        </MobileNativeChatOpenFileContext.Provider>
      </MarkdownLinkHandlerContext.Provider>
      {beside?.(() => setBeside(null))}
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
