import type { MobileSessionGroups } from '../../../session/mobile-session-groups'
import { useCallback, useState } from 'react'
import { MobileLinkActionSheet } from '../../../browser/link-open/MobileLinkActionSheet'
import { openMobileWebLink } from '../../../browser/link-open/mobile-web-link-open'
import type { OpenUrlInOrca } from '../../../browser/tab-navigation/use-open-url-in-orca'

export type MobileTerminalLinkOpenController = Pick<
  MobileSessionGroups,
  'terminalPreferences' | 'selection'
>

export function useMobileTerminalLinkOpen(
  controller: MobileTerminalLinkOpenController,
  openInOrca: OpenUrlInOrca | undefined
) {
  const { activeHandleRef } = controller.selection
  const { linkOpenMode } = controller.terminalPreferences
  const tabId = controller.selection.activeSessionTab?.id
  const [asked, setAsked] = useState<{ url: string; tabId: string | undefined } | null>(null)
  // A sheet asked from one tab must not reappear after the person returns to it.
  if (asked && asked.tabId !== tabId) {
    setAsked(null)
  }
  const handleTerminalOpenUrl = useCallback(
    (handle: string, url: string) => {
      if (handle !== activeHandleRef.current) {
        return
      }
      openMobileWebLink(url, linkOpenMode, openInOrca, (link) => setAsked({ url: link, tabId }))
    },
    [activeHandleRef, linkOpenMode, openInOrca, tabId]
  )
  const terminalLinkSheet =
    asked && asked.tabId === tabId ? (
      <MobileLinkActionSheet
        url={asked.url}
        openInOrca={openInOrca}
        onClose={() => setAsked(null)}
      />
    ) : null
  return { handleTerminalOpenUrl, terminalLinkSheet }
}
