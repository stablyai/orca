import { useEffect, useRef, type ReactNode } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react-native'
import { StyleSheet, Text, View } from 'react-native'
import { useSegments } from 'expo-router'
import { botHomeWorktreeId } from '../bots/core/host-bots-read'
import { asNavBarButton, NavBarButton, NavBarButtonGroup } from '../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { NavRailSlot } from '../layout/nav-rail'
import {
  openUnasked,
  setStepping,
  useHasBeside,
  useOpensBeside,
  useShownBeside,
  type Beside
} from '../navigation/open-beside'
import { useAppScreenFocused } from '../navigation/use-app-screen-focus'
import { type } from '../theme/mobile-theme'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { FeedAsk } from './use-feed-asks'

/** Between the arrows, inside their capsule. */
const Count = asNavBarButton(function Count({ children }: { children: ReactNode }) {
  return <View style={styles.count}>{children}</View>
})

const LED_ON = new Set(['files', 'source-control', 'review', 'agent-history'])

function isWorkspaceBeside(ask: FeedAsk, beside: Beside | null): boolean {
  return ask.kind === 'agent'
    ? beside?.hostId === ask.row.hostId && beside.targetId === ask.row.entry.worktreeId
    : beside?.hostId === ask.bot.pairedHostId && beside.targetId === botHomeWorktreeId(ask.bot.bot)
}

/** Whether this ask's chat, or its bot, is what stands beside Feed. */
export const isAskBeside = (ask: FeedAsk, beside: Beside | null): boolean =>
  isWorkspaceBeside(ask, beside) &&
  (ask.kind !== 'agent' || beside?.paneKey === ask.row.entry.agent.paneKey)

/** On an opened iPhone Duo: the first thing that needs you opens beside Feed by itself, and the side strip steps through the rest. */
export function FeedAskSteps({
  asks,
  active,
  onOpen
}: {
  asks: readonly FeedAsk[]
  /** Feed is the tab in view. */
  active: boolean
  onOpen: (ask: FeedAsk) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const opensBeside = useOpensBeside()
  const hasBeside = useHasBeside()
  const beside = useShownBeside()
  const focused = useAppScreenFocused()
  // Which of a bot's asks was opened; what stands beside Feed names only the bot.
  const last = useRef<string | null>(null)
  const open = (ask: FeedAsk) => {
    last.current = ask.key
    onOpen(ask)
  }
  const first = asks[0]
  // Once each time the phone opens on Feed: going Back leaves that side empty.
  const settled = useRef(false)
  useEffect(() => {
    if (!opensBeside) {
      settled.current = false
    } else if (hasBeside) {
      settled.current = true
    } else if (active && focused && first && !settled.current) {
      settled.current = true
      openUnasked(() => open(first))
    }
  })
  // A screen that led on, to a file or the changes, has its own Back and tools there.
  const [, , screen] = useSegments() as string[]
  const steps = opensBeside && active && asks.length > 0 && !LED_ON.has(screen ?? '')
  useEffect(() => {
    setStepping(steps)
    return () => setStepping(false)
  }, [steps])
  if (!steps) {
    return null
  }
  const shown = asks.filter((ask) => isWorkspaceBeside(ask, beside))
  const current =
    shown.find((ask) => ask.key === last.current) ?? shown.find((ask) => isAskBeside(ask, beside))
  const at = current ? asks.indexOf(current) : -1
  const before = at > 0 ? asks[at - 1] : undefined
  const after = asks[at + 1]
  return (
    <NavRailSlot slot="steps">
      <NavBarButtonGroup rail>
        <NavBarButton
          icon={ChevronUp}
          accessibilityLabel={t('home.feed.previousAsk', 'Previous one that needs you')}
          disabled={!before}
          onPress={() => before && open(before)}
        />
        <Count>
          <Text
            style={[type.meta, { color: colors.textSecondary }]}
            numberOfLines={1}
            maxFontSizeMultiplier={1}
          >
            {at === -1
              ? asks.length
              : t('home.feed.askPosition', '{{at}} of {{count}}', {
                  at: at + 1,
                  count: asks.length
                })}
          </Text>
        </Count>
        <NavBarButton
          icon={ChevronDown}
          accessibilityLabel={t('home.feed.nextAsk', 'Next one that needs you')}
          disabled={!after}
          onPress={() => after && open(after)}
        />
      </NavBarButtonGroup>
    </NavRailSlot>
  )
}

const styles = StyleSheet.create({
  count: { height: 16, alignItems: 'center', justifyContent: 'center' }
})
