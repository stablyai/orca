import { useRouter } from 'expo-router'
import { useRef, useState } from 'react'
import type { HostInstance } from 'react-native'
import { Bell, Files, ListTodo, Settings, Zap } from 'lucide-react-native'
import Svg, { Path } from 'react-native-svg'
import { MobileArtifacts } from '../../artifacts/MobileArtifacts'
import { useArtifactHosts } from '../../artifacts/use-artifact-hosts'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import { PickerModal } from '../../components/sheets/PickerModal'
import { useConnectedHostPicker } from '../../host-catalog/selection/use-connected-host-picker'
import type { HostProfile } from '../../host-catalog/host-profile'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useOpenMobileTasks } from '../../tasks/use-open-mobile-tasks'
import type { HomeTabId } from './home-tabs'
import type { HomeTabIconProps } from './home-tab-icons'
import { TabButton } from './MobileHomeTabBar'

/** The tab bar's last slot: a menu of the destinations that don't earn a tab of their own. */
export function MobileHomeMoreTab(props: {
  active: HomeTabId
  activityBadge: number
  connectedHosts: HostProfile[]
  onSelect: (tab: HomeTabId) => void
}) {
  const t = useMobileTranslation()
  const anchorRef = useRef<HostInstance | null>(null)
  const [open, setOpen] = useState(false)
  const hostPicker = useConnectedHostPicker(props.connectedHosts)
  const artifactHosts = useArtifactHosts(props.connectedHosts, open)
  const artifactPicker = useConnectedHostPicker(artifactHosts)
  const [artifactHostId, setArtifactHostId] = useState<string | null>(null)
  const artifactHost = artifactHosts.find((host) => host.id === artifactHostId)
  if (artifactHostId && !artifactHost) {
    setArtifactHostId(null)
  }
  const router = useRouter()
  const openTasks = useOpenMobileTasks()
  const tasksDisabled = props.connectedHosts.length === 0
  return (
    <>
      <TabButton
        ref={anchorRef}
        icon={MoreIcon}
        label={t('home.tabs.more', 'More')}
        selected={props.active === 'activity' || props.active === 'automations' || open}
        expanded={open}
        badge={props.activityBadge}
        onPress={() => setOpen(true)}
      />
      <PullDownMenu
        visible={open}
        anchorRef={anchorRef}
        onClose={() => setOpen(false)}
        groups={[
          [
            {
              id: 'activity',
              label: t('home.tabs.activity', 'Activity'),
              icon: Bell,
              status: props.activityBadge > 0 ? String(props.activityBadge) : undefined,
              checked: props.active === 'activity',
              onPress: () => props.onSelect('activity')
            },
            {
              id: 'automations',
              label: t('home.tabs.automations', 'Automations'),
              icon: Zap,
              checked: props.active === 'automations',
              onPress: () => props.onSelect('automations')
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
            ...(artifactHosts.length
              ? [
                  {
                    id: 'artifacts',
                    label: t('home.more.artifacts', 'Artifacts'),
                    icon: Files,
                    closeBeforePress: true,
                    onPress: () => artifactPicker.pickHost(setArtifactHostId)
                  }
                ]
              : []),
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
      {artifactHost ? (
        <MobileArtifacts host={artifactHost} onClose={() => setArtifactHostId(null)} />
      ) : null}
      <PickerModal
        title={t('home.more.artifactsOn', 'Open Artifacts on')}
        {...artifactPicker.pickerProps}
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
