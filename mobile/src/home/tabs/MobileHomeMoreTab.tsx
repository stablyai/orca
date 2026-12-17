import { useRouter } from 'expo-router'
import { createContext, use, useEffect, useRef, useState } from 'react'
import { StyleSheet, View, type HostInstance } from 'react-native'
import { ListTodo, Settings, Zap } from 'lucide-react-native'
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated'
import Svg, { Path } from 'react-native-svg'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import { PickerModal } from '../../components/sheets/PickerModal'
import { useConnectedHostPicker } from '../../host-catalog/selection/use-connected-host-picker'
import type { HostProfile } from '../../host-catalog/host-profile'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { useOpenMobileTasks } from '../../tasks/use-open-mobile-tasks'
import type { HomeTabIconProps } from './home-tab-icons'
import { HOME_EASE_OUT } from './home-tabs'
import { TabButton } from './MobileHomeTabBar'

const MoreMenuOpen = createContext(false)

/** The tab bar's last slot: a menu of the destinations that don't earn a tab of their own. */
export function MobileHomeMoreTab(props: {
  /** A tab reached through this menu is showing. */
  selected: boolean
  connectedHosts: HostProfile[]
  onOpenAutomations: () => void
}) {
  const t = useMobileTranslation()
  const anchorRef = useRef<HostInstance | null>(null)
  const [open, setOpen] = useState(false)
  const hostPicker = useConnectedHostPicker(props.connectedHosts)
  const router = useRouter()
  const openTasks = useOpenMobileTasks()
  const tasksDisabled = props.connectedHosts.length === 0
  return (
    <>
      <MoreMenuOpen value={open}>
        <TabButton
          ref={anchorRef}
          icon={MoreIcon}
          label={t('home.tabs.more', 'More')}
          selected={props.selected || open}
          expanded={open}
          badge={0}
          onPress={() => setOpen(true)}
        />
      </MoreMenuOpen>
      <PullDownMenu
        visible={open}
        anchorRef={anchorRef}
        onClose={() => setOpen(false)}
        groups={[
          [
            {
              id: 'automations',
              label: t('home.tabs.automations', 'Automations'),
              icon: Zap,
              checked: props.selected,
              onPress: props.onOpenAutomations
            },
            {
              id: 'tasks',
              label: t('home.sections.tasks', 'Tasks'),
              icon: ListTodo,
              disabled: tasksDisabled,
              hint: tasksDisabled
                ? t('home.more.tasksNeedsComputer', 'Connect a computer to see its tasks')
                : undefined,
              // A host picker may follow, and iOS can't present it over the menu.
              closeBeforePress: true,
              onPress: () => hostPicker.pickHost((hostId) => openTasks(hostId))
            },
            {
              id: 'settings',
              label: t('home.more.settings', 'Settings'),
              icon: Settings,
              closeBeforePress: true,
              onPress: () => router.push('/settings')
            }
          ]
        ]}
      />
      <PickerModal
        title={t('home.listFooter.openTasksOn', 'Open Tasks on')}
        {...hostPicker.pickerProps}
      />
    </>
  )
}

// Up and down chevrons drawn like the other tab glyphs; they part while the menu is open.
const CHEVRON_UP = 'M7.5 9.75 12 5.25l4.5 4.5'
const CHEVRON_DOWN = 'M7.5 14.25 12 18.75l4.5-4.5'
const SPREAD_PT = 1.5

function MoreIcon({ size, color, active }: HomeTabIconProps) {
  const open = use(MoreMenuOpen)
  const reduceMotion = useReduceMotion()
  // Reduce Motion keeps the chevrons still.
  const parted = open && !reduceMotion
  const spread = useSharedValue(parted ? 1 : 0)
  useEffect(() => {
    spread.set(withTiming(parted ? 1 : 0, { duration: 220, easing: HOME_EASE_OUT }))
  }, [parted, spread])
  const upStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: -SPREAD_PT * spread.get() }]
  }))
  const downStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: SPREAD_PT * spread.get() }]
  }))
  const stroke = {
    fill: 'none',
    stroke: color,
    strokeWidth: active ? 2.25 : 1.75,
    strokeLinecap: 'round',
    strokeLinejoin: 'round'
  } as const
  return (
    <View style={{ width: size, height: size }}>
      <Animated.View style={[StyleSheet.absoluteFill, upStyle]}>
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path {...stroke} d={CHEVRON_UP} />
        </Svg>
      </Animated.View>
      <Animated.View style={[StyleSheet.absoluteFill, downStyle]}>
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path {...stroke} d={CHEVRON_DOWN} />
        </Svg>
      </Animated.View>
    </View>
  )
}
