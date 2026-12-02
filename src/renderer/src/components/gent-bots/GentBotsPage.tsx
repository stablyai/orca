import { useEffect, useLayoutEffect } from 'react'
import { useAppStore } from '@/store'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { GentBotList } from './GentBotList'
import { GentChatHost } from './GentChatHost'
import { useGentBotEntries, useGentBotPicks, type GentBotEntry } from './use-gent-bot-entries'
import './gent-bots.css'

// Frame: [Orca's app rail, the shell's] | list 280 fixed | chat fills (Orca's transcript, capped by
// its own width setting). The header lives in the titlebar strip (GentBotsTitlebar).
// Containers: one row per bot, no cards; the lead bot is a big face pinned on top.
// Responsive contract (container query `gent-bots` in gent-bots.css):
//   >= 760px  list 280 | chat
//   <  760px  list 88, faces only (search, tabs and copy drop) | chat
export default function GentBotsPage(): React.JSX.Element {
  const entries = useGentBotEntries()
  const { selected, lead } = useGentBotPicks(entries)
  useReadWhileOnScreen(selected)
  // The titlebar lines its title up with the chat column once the lazy page has laid out.
  useLayoutEffect(() => {
    window.dispatchEvent(new Event('gent-bots-layout'))
  }, [])
  return (
    <div className="gent-bots">
      <GentBotList entries={entries} selectedKey={selected?.key ?? null} lead={lead} />
      <section className="gent-bots-chat" data-gent-chat-column aria-label={selected?.bot.name}>
        {selected ? (
          <GentChatHost key={selected.key} bot={selected.bot} />
        ) : (
          <div className="gent-bots-chat-empty">Pick a bot or make one with +.</div>
        )}
      </section>
    </div>
  )
}

/** The chat on screen is read, as Orca reads a workspace page the owner is looking at; a reply
 *  that lands while the window is hidden stays unread until it comes back. */
function useReadWhileOnScreen(entry: GentBotEntry | null): void {
  const unread = entry?.home.isUnread ?? false
  const bot = entry?.bot
  useEffect(() => {
    if (!unread || !bot) {
      return
    }
    const read = (): void => {
      if (document.visibilityState === 'visible') {
        useAppStore
          .getState()
          .setWorkspaceUnreadByUser(folderWorkspaceKey(bot.folderWorkspaceId), false, bot.hostId)
      }
    }
    read()
    document.addEventListener('visibilitychange', read)
    return () => document.removeEventListener('visibilitychange', read)
  }, [unread, bot])
}
