import { useMobileSearchKey } from '../../platform/keyboard/use-mobile-search-key'
import { Plus } from 'lucide-react-native'
import { useState, useCallback, useMemo, useEffect, type ReactNode } from 'react'
import { Keyboard, Platform, StyleSheet, View, type ViewStyle } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { MobileHomeData } from '../use-mobile-home-data'
import type { AgentListRowHandlers } from '../../agents/MobileAgentListRows'
import type { HomeBotRow } from '../bots/home-bot-rows'
import { BottomSearchBar } from '../../components/nav-bar/BottomSearchBar'
import { MotionView } from '../../components/motion/css-transition'
import { REDUCED_MOTION_FADE_MS } from '../../components/motion/sheet-motion-values'
import { useFadePresence } from '../../components/motion/use-fade-presence'
import { asTopLevel, everyRow, hostAgents } from '../../agents/agent-list-rows'
import { useOpenMobileSession } from '../../session/use-open-mobile-session'
import { createHomeSearch, EMPTY_RESULTS, type HomeSearchWorkspace } from './home-search-model'
import { MobileHomeFeedSearchResults } from './MobileHomeFeedSearchResults'
import { HomeFeedStartSheet } from './HomeFeedStartSheet'
import { homeSideChatBots, useStartHomeBotSideChat } from '../bots/use-start-home-bot-side-chat'

// Short enough to filter between keystrokes, long enough to skip ranking every one.
const SEARCH_DEBOUNCE_MS = 120

/** Feed's bottom search: find a bot, workspace or agent on any computer, or start something new. */
export type FeedSearchProps = {
  data: MobileHomeData
  active: boolean
  focusSearch?: boolean
  onFocusHandled?: () => void
  onDismissSearch?: () => void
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
  const { data, onBarHeightChange, barHeight, onOpenBot } = props
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  // Over Feed, which stays laid out under it: hidden, its sections would all slide in from the top again.
  const resultsPage = useFadePresence(open)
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
  const [debouncedQuery, setDebouncedQuery] = useState('')
  useEffect(() => {
    if (!query.trim()) {
      return
    }
    const timer = setTimeout(() => setDebouncedQuery(query), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [query])
  // Clearing the field clears results at once; only typing waits. A closed page keeps its results as it fades.
  const settledQuery = query.trim() || !open ? debouncedQuery : ''
  const searching = props.active && resultsPage.mounted && settledQuery.trim() !== ''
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
    setOpen(false)
    Keyboard.dismiss()
  }, [])
  const dismiss = props.onDismissSearch ?? done
  const closeSearch = open && props.active && !startOpen ? dismiss : null
  useMobileSearchKey('escape', closeSearch)
  useMobileSearchKey('k', closeSearch)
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
  const panel = resultsPage.mounted ? (
    <MotionView
      ref={resultsPage.motion.ref}
      style={[StyleSheet.absoluteFill, resultsPage.motion.style]}
      pointerEvents={open ? 'auto' : 'none'}
    >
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
    </MotionView>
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
      inColumn
      autoFocus={props.focusSearch}
      searchShortcutPage={Platform.OS === 'ios' || !!props.onDismissSearch}
      onFocus={() => {
        props.onFocusHandled?.()
        if (!open) {
          setDebouncedQuery('')
          setOpen(true)
        }
      }}
      hasSearch={open}
      onBlur={props.onFocusHandled}
      onClear={dismiss}
      primary={{
        icon: Plus,
        accessibilityLabel: t('home.bottomBar.new', 'New'),
        onPress: props.onNewWorkspace ?? (() => setStartOpen(true)),
        ...(hasBots
          ? {
              onLongPress: () => setStartOpen(true),
              accessibilityHint: t('home.start.hold', 'Hold for bots')
            }
          : {}),
        disabled: !hasBots && !props.onNewWorkspace,
        // Keep the plus button visually paired with the search field.
        plain: true
      }}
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
      <View style={styles.fill}>
        <View style={[styles.fill, open && COVERED]} aria-hidden={open}>
          {props.children}
        </View>
        {panel}
      </View>
      {bar}
      {sheet}
    </>
  )
}

const styles = StyleSheet.create({ fill: { flex: 1 } })

// On the page, Tab would still reach a covered Feed. It hides once the results have faded in, and is back at once.
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: react-native-web passes these CSS strings through; guarded by Platform.OS === 'web'.
const COVERED = (
  Platform.OS === 'web'
    ? {
        visibility: 'hidden',
        transitionProperty: 'visibility',
        transitionDuration: `${REDUCED_MOTION_FADE_MS}ms`
      }
    : null
) as ViewStyle | null
