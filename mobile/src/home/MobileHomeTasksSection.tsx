import { memo } from 'react'
import { ListTodo, type LucideIcon } from 'lucide-react-native'
import { ListRow } from '../ui/components/ListRow'
import { View } from '../ui/primitives'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { PickerModal } from '../components/sheets/PickerModal'
import { useConnectedHostPicker } from '../host-catalog/selection/use-connected-host-picker'
import type { HostProfile } from '../host-catalog/host-profile'

type HomeHostSectionProps = {
  connectedHosts: HostProfile[]
  onOpen: (hostId: string) => void
}

// Home rebuilds its connected list on every connection tick; the same computers draw the same section.
const sameSection = (previous: HomeHostSectionProps, next: HomeHostSectionProps): boolean =>
  previous.onOpen === next.onOpen &&
  previous.connectedHosts.length === next.connectedHosts.length &&
  previous.connectedHosts.every((host, at) => host === next.connectedHosts[at])

/** Home's Tasks row, opening on a connected computer. */
export const MobileHomeTasksSection = memo(function MobileHomeTasksSection(
  props: HomeHostSectionProps
) {
  const t = useMobileTranslation()
  return (
    <HomeSection
      {...props}
      icon={ListTodo}
      title={t('home.sections.tasks', 'Tasks')}
      pickerTitle={t('home.listFooter.openTasksOn', 'Open Tasks on')}
    />
  )
}, sameSection)

function HomeSection(
  props: HomeHostSectionProps & {
    icon: LucideIcon
    title: string
    pickerTitle: string
  }
) {
  const hostPicker = useConnectedHostPicker(props.connectedHosts)
  // Nothing to browse until a computer is connected; the row appears then.
  if (props.connectedHosts.length === 0) {
    return null
  }
  return (
    <>
      {/* The row already says Tasks, so it needs no heading of its own. */}
      <View className="pt-6">
        <ListRow
          title={props.title}
          leading={{ kind: 'tile', icon: props.icon }}
          navigates
          onPress={() => hostPicker.pickHost(props.onOpen)}
        />
      </View>
      <PickerModal title={props.pickerTitle} {...hostPicker.pickerProps} />
    </>
  )
}
