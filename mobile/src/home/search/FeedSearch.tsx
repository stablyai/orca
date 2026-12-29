import { Plus } from 'lucide-react-native'
import {
  useState,
  useCallback,
  useMemo,
  useEffect,
  useLayoutEffect,
  useRef,
  type ReactNode
} from 'react'
import { Keyboard, View } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useBackClaim } from '../../navigation/use-back-claim'
import type { MobileHomeData } from '../use-mobile-home-data'
import type { AgentListRowHandlers } from '../../agents/MobileAgentListRows'
import type { HomeBotRow } from '../bots/home-bot-rows'
import { BottomSearchBar } from '../../components/nav-bar/BottomSearchBar'
import { asTopLevel, everyRow, hostAgents } from '../../agents/agent-list-rows'
import { useOpenMobileSession } from '../../session/use-open-mobile-session'
import { BOTS_IN_LAUNCHER_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import { connectionHostStatus } from '../../query/host-status-query'
import { useRpcClientContext } from '../../transport/connection/client-context'
import { createHomeSearch, EMPTY_RESULTS, type HomeSearchWorkspace } from './home-search-model'
import { MobileHomeFeedSearchResults } from './MobileHomeFeedSearchResults'
import { savedFormsLackBots } from './saved-forms-lack-bots'
import { HomeFeedStartSheet } from './HomeFeedStartSheet'
import { homeSideChatBots, useStartHomeBotSideChat } from '../bots/use-start-home-bot-side-chat'

// Short enough to filter between keystrokes, long enough to skip ranking every one.
const SEARCH_DEBOUNCE_MS = 120

/** Feed's bottom search: find a bot, workspace or agent on any computer, or start something new. */
export type FeedSearchProps = {
  data: MobileHomeData
  active: boolean
  onOpenBot: (row: HomeBotRow, paneKey?: string) => void
  agentHandlers: AgentListRowHandlers
  onNewWorkspace?: () => void
  onNewBot?: () => void
  barHeight: number
  onBarHeightChange: (height: number) => void
}
export function FeedSearch(props: FeedSearchProps & { children: ReactNode }) {
  const t = useMobileTranslation()
  const openMobileSession = useOpenMobileSession()
  const clients = useRpcClientContext()
  const { data, onBarHeightChange, barHeight, onOpenBot } = props
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [startOpen, setStartOpen] = useState(false)
  const startSideChat = useStartHomeBotSideChat(props.active)
  const sideChatBots = useMemo(
    () => (props.active ? homeSideChatBots(data.bots.rows) : []),
    [data.bots.rows, props.active]
  )
  const hasBots = sideChatBots.length > 0
  if (startOpen && !hasBots) {
    setStartOpen(false)
  }
  const openingRef = useRef<symbol | null>(null)
  useLayoutEffect(() => {
    return () => {
      openingRef.current = null
    }
  }, [props.active, hasBots])
  const formsLackBots = () =>
    clients
      .getAllClients()
      .some(
        ({ client }) =>
          connectionHostStatus(client)?.status.capabilities?.includes(
            BOTS_IN_LAUNCHER_RUNTIME_CAPABILITY
          ) === false
      )
  const openNew = async () => {
    const { onNewWorkspace } = props
    if (!onNewWorkspace || (hasBots && formsLackBots())) {
      setStartOpen(true)
      return
    }
    if (!hasBots) {
      onNewWorkspace()
      return
    }
    if (openingRef.current) {
      return
    }
    const opening = Symbol()
    openingRef.current = opening
    // Only connected computers are offered in the launcher; an offline one's old page can't open.
    const lackBots = await savedFormsLackBots(data.connectedHosts.map(({ id }) => id))
    if (openingRef.current !== opening) {
      return
    }
    openingRef.current = null
    if (lackBots) {
      setStartOpen(true)
    } else {
      onNewWorkspace()
    }
  }
  const [debouncedQuery, setDebouncedQuery] = useState('')
  useEffect(() => {
    if (!query.trim()) {
      return
    }
    const timer = setTimeout(() => setDebouncedQuery(query), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [query])
  // Clearing the field clears results at once; only typing waits.
  const settledQuery = query.trim() ? debouncedQuery : ''
  const searching = props.active && settledQuery.trim() !== ''
  const search = useMemo(() => {
    if (!searching) {
      return null
    }
    const agents = data.sortedHosts.flatMap((host) =>
      everyRow(hostAgents(data.agentList, host.id).roots).map(asTopLevel)
    )
    return createHomeSearch({
      now: data.agentList.now,
      bots: data.bots.rows,
      hosts: data.sortedHosts,
      worktreeInfo: data.worktreeInfo,
      agents
    })
  }, [searching, data.agentList, data.bots.rows, data.sortedHosts, data.worktreeInfo])
  const results = useMemo(() => search?.(settledQuery) ?? EMPTY_RESULTS, [search, settledQuery])
  const changeQuery = (text: string) => {
    setQuery(text)
    if (!text.trim()) {
      setDebouncedQuery('')
    }
  }
  // Leaving search for what was picked: the next visit to Feed starts clean.
  const done = useCallback(() => {
    setQuery('')
    setDebouncedQuery('')
    setOpen(false)
    Keyboard.dismiss()
  }, [])
  useBackClaim(
    props.active && open
      ? () => {
          done()
          return true
        }
      : null
  )
  const then =
    <A extends unknown[]>(action: (...args: A) => void) =>
    (...args: A) => {
      done()
      action(...args)
    }
  const openWorkspace = (row: HomeSearchWorkspace) =>
    openMobileSession({
      hostId: row.hostId,
      worktreeId: row.worktreeId,
      name: row.displayName,
      ...(row.executionHost ? { executionHost: row.executionHost } : {}),
      // Home's lists span computers, so Back returns here rather than to one computer's list.
      standalone: true
    })
  const agentHandlers = useMemo(
    () => ({
      ...props.agentHandlers,
      onOpen: (row: Parameters<typeof props.agentHandlers.onOpen>[0]) => {
        done()
        props.agentHandlers.onOpen(row)
      }
    }),
    [done, props.agentHandlers]
  )
  const panel =
    props.active && open ? (
      <MobileHomeFeedSearchResults
        query={settledQuery}
        results={results}
        hosts={data.sortedHosts}
        bottomInset={barHeight}
        agentHandlers={agentHandlers}
        onOpenBot={then(onOpenBot)}
        onOpenWorkspace={then(openWorkspace)}
        onNewWorkspace={props.onNewWorkspace ? then(props.onNewWorkspace) : undefined}
        onNewBot={props.onNewBot ? then(props.onNewBot) : undefined}
      />
    ) : null
  const bar = props.active ? (
    <BottomSearchBar
      value={query}
      onChangeText={changeQuery}
      placeholder={t('home.search.placeholder', 'Search or start new')}
      // The tab bar under it already keeps clear of the home indicator.
      bottomInset={0}
      grouped
      prominent
      onFocus={() => setOpen(true)}
      hasSearch={open}
      onClear={done}
      primary={
        // + opens the launcher, as on every tab; holding it lists the bots on every computer, and so does
        // a tap while some computer's form is too old to offer its bots.
        hasBots || props.onNewWorkspace
          ? {
              icon: Plus,
              accessibilityLabel: t('home.bottomBar.new', 'New'),
              onPress: () => void openNew(),
              ...(hasBots
                ? {
                    onLongPress: () => {
                      openingRef.current = null
                      setStartOpen(true)
                    },
                    accessibilityHint: t('home.start.hold', 'Hold for bots')
                  }
                : {}),
              // Keep the plus button visually paired with the search field.
              plain: true
            }
          : undefined
      }
      onCoveredHeightChange={onBarHeightChange}
    />
  ) : null
  // Kept mounted after the last bot goes, so a pick still runs once Start finishes closing.
  const sheet = (
    <HomeFeedStartSheet
      visible={startOpen}
      onClose={() => setStartOpen(false)}
      bots={sideChatBots}
      onNewWorkspace={props.onNewWorkspace}
      onNewBot={props.onNewBot}
      onStartSideChat={startSideChat}
    />
  )
  return (
    <>
      <View style={panel ? { display: 'none' } : { flex: 1 }}>{props.children}</View>
      {panel}
      {bar}
      {sheet}
    </>
  )
}
