import { createContext, useContext } from 'react'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { IconButton } from '../../ui/components/IconButton'
import { Text as CssText, View } from '../../ui/primitives'
import { CountBadge } from '../../ui/components/Badge'
import {
  countMobileSessionDesktopTabs,
  type MobileSessionTabSummary
} from './mobile-session-tab-rows'
import { mobileTabCountLabel } from './mobile-tab-count-label'

const CountContext = createContext(0)

// IconButton draws an icon; this one is the tab count in a box on the 24 grid, in the colour the
// button gives it (a 1.5 line like every glyph, caption bold for the count).
function TabCountGlyph({ color }: { size?: number; color?: string; strokeWidth?: number }) {
  const count = useContext(CountContext)
  return (
    <View className="size-6 items-center justify-center">
      <View
        className="h-5 min-w-5 items-center justify-center rounded-sm border-[1.5px] px-0.5"
        style={{ borderColor: color }}
      >
        <CssText className="text-caption font-bold tabular-nums" style={{ color }}>
          {count > 99 ? '99+' : count}
        </CssText>
      </View>
    </View>
  )
}

/** The boxed tab count that opens the sidebar, with how many other tabs need you on its corner. */
export function MobileSessionTabsButton({
  tabs,
  activeTabId,
  active,
  onPress
}: {
  tabs: readonly MobileSessionTabSummary[]
  activeTabId: string | null
  /** The docked sidebar is showing. */
  active: boolean
  onPress: () => void
}) {
  const t = useMobileTranslation()
  const count = countMobileSessionDesktopTabs(tabs)
  const needYou = countMobileSessionDesktopTabs(
    tabs.filter((row) => row.tab.id !== activeTabId && row.group === 'needs-you')
  )
  const countLabel = mobileTabCountLabel(t, count)
  const needYouLabel =
    needYou === 1
      ? t('session.tabBar.needYou_one', '{{count}} needs you', { count: needYou })
      : t('session.tabBar.needYou_other', '{{count}} need you', { count: needYou })
  return (
    <CountContext.Provider value={count}>
      <View>
        <IconButton
          icon={TabCountGlyph}
          selected={active}
          accessibilityLabel={needYou > 0 ? `${countLabel}, ${needYouLabel}` : countLabel}
          onPress={onPress}
        />
        {needYou > 0 ? (
          // Paper's count on an icon: anchored left 22, top 4.
          <CountBadge
            count={needYou}
            tone="warning"
            className="pointer-events-none absolute top-1 left-5.5"
          />
        ) : null}
      </View>
    </CountContext.Provider>
  )
}
