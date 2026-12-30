import { useLocalSearchParams } from 'expo-router'
import { AppPageRoute } from '../src/mobile-web-shell/app-page/AppPageRoute'
import BuiltIn from '../src/settings/screens/host-settings'

export default function HostSettingsRoute() {
  const { id } = useLocalSearchParams<{ id?: string }>()
  return (
    <AppPageRoute
      pathname="/host-settings"
      {...(id === undefined ? {} : { params: { id } })}
      builtIn={BuiltIn}
    />
  )
}
