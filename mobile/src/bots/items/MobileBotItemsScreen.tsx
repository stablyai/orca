import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useFocusEffect, useLocalSearchParams, useNavigation } from 'expo-router'
import { firstParam } from '../../navigation/route-param-reader'
import { useBackPastBeneath, useRouteHandoff } from '../../navigation/route-handoff'
import {
  useWorkspaceExecutionHost,
  workspaceRouteHref
} from '../../navigation/workspace-execution-host'
import {
  BOT_ITEMS_OPEN_PANE_KEY,
  BOT_ITEMS_RESTORED_PARAM,
  botItemsPageKey,
  useBotItemsPageBack,
  useBotItemsPageHost,
  useBotItemsPageLaunch,
  useShowBotItemsPage,
  type BotItemsPageView
} from './bot-items-page-host'
import type { BotPanelOpen } from '../panel/MobileBotPanel'

/** Whether this screen is the one in front of its stack. */
function useInFront(): boolean {
  const [inFront, setInFront] = useState(true)
  useFocusEffect(
    useCallback(() => {
      setInFront(true)
      return () => setInFront(false)
    }, [])
  )
  return inFront
}

/** The bot's Items page, pushed over its session like Files and Source control. */
export function MobileBotItemsScreen() {
  const params = useLocalSearchParams<{
    hostId?: string | string[]
    worktreeId?: string | string[]
    at?: string | string[]
    restored?: string | string[]
  }>()
  const hostId = firstParam(params.hostId) ?? ''
  const worktreeId = firstParam(params.worktreeId) ?? ''
  const restored = firstParam(params[BOT_ITEMS_RESTORED_PARAM]) === '1'
  const executionHost = useWorkspaceExecutionHost()
  const { open, slot } = useBotItemsPageLaunch(firstParam(params.at))
  const key =
    slot && hostId && worktreeId ? botItemsPageKey(hostId, worktreeId, executionHost, slot) : null
  const navigation = useNavigation()
  const router = useRouteHandoff()
  const back = useCallback(() => navigation.goBack(), [navigation])
  // Opening a chat pops only Items. Back to Activity or another bot skips this session too.
  useBotItemsPageBack(key, back)
  const backPastBot = useBackPastBeneath()
  const close = 'only' in open && open.only ? backPastBot : back
  const shown = useInFront()
  const page = useDrawnPage(key, { open, close, docked: false, shown })
  // Without its session beneath as it mounts (a page restored on its own), open the session with Items intent once.
  const orphan = useRef(page === null)
  useEffect(() => {
    if (orphan.current && hostId && worktreeId) {
      orphan.current = false
      const sessionHref = `/h/${encodeURIComponent(hostId)}/session/${encodeURIComponent(worktreeId)}`
      const target = restored
        ? sessionHref
        : `${sessionHref}?paneKey=${encodeURIComponent(BOT_ITEMS_OPEN_PANE_KEY)}`
      router.replace(workspaceRouteHref(target, executionHost))
    }
  }, [hostId, worktreeId, executionHost, restored, router])
  // In front, the session's mic beneath serves an item's comment.
  useShowBotItemsPage(key, shown)
  return page
}

/** The docked page, in the session's side column on a wide screen. */
export function MobileBotItemsDock(props: {
  hostId: string
  worktreeId: string
  slot?: string
  open: BotPanelOpen
  onClose: () => void
}) {
  const executionHost = useWorkspaceExecutionHost()
  const key = botItemsPageKey(props.hostId, props.worktreeId, executionHost, props.slot)
  return useDrawnPage(key, {
    open: props.open,
    close: props.onClose,
    docked: true,
    shown: useInFront()
  })
}

/** The page as the session last published it. The session republishes as it renders; covered, the page
 *  keeps what it last drew, so renders beneath don't rebuild what no one sees, and a moment without
 *  one (a reconnect) keeps the last. */
function useDrawnPage(key: string | null, view: BotItemsPageView) {
  const published = useBotItemsPageHost(key)
  // Functions, so wrapped: useState would call one as its initializer.
  const [kept, setKept] = useState(() => published)
  if (view.shown && published && published !== kept) {
    setKept(() => published)
  }
  const host = view.shown ? (published ?? kept) : kept
  const { open, close, docked, shown } = view
  return useMemo(
    () => (host ? host({ open, close, docked, shown }) : null),
    [host, open, close, docked, shown]
  )
}
