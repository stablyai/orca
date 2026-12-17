import { useRouter } from 'expo-router'
import { useRef, useState } from 'react'
import type { HostInstance } from 'react-native'
import { ListTodo, Settings, Zap } from 'lucide-react-native'
import Svg, { Path } from 'react-native-svg'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import { PickerModal } from '../../components/sheets/PickerModal'
import { useConnectedHostPicker } from '../../host-catalog/selection/use-connected-host-picker'
import type { HostProfile } from '../../host-catalog/host-profile'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useOpenMobileTasks } from '../../tasks/use-open-mobile-tasks'
import type { HomeTabIconProps } from './home-tab-icons'
import { TabButton } from './MobileHomeTabBar'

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
      <TabButton
        ref={anchorRef}
        icon={MoreIcon}
        label={t('home.tabs.more', 'More')}
        selected={props.selected || open}
        expanded={open}
        badge={0}
        onPress={() => setOpen(true)}
      />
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

// Three bare dots; they grow a touch when active, standing in for the other glyphs' solid state.
const dots = (r: number) =>
  [5, 12, 19]
    .map((x) => `M${x - r} 12a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0-${2 * r} 0Z`)
    .join('')
const DOTS_IDLE = dots(1.75)
const DOTS_ACTIVE = dots(2.125)

function MoreIcon({ size, color, active }: HomeTabIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path fill={color} d={active ? DOTS_ACTIVE : DOTS_IDLE} />
    </Svg>
  )
}
