import { Redirect, useLocalSearchParams, useRouter } from 'expo-router'
import HostChatSettingsScreen from '../src/settings/host-chat-settings-screen'

export default function HostChatSettingsRoute() {
  const router = useRouter()
  const { hostId } = useLocalSearchParams<{ hostId?: string }>()
  if (typeof hostId !== 'string' || hostId.length === 0) {
    // The stack hides its header, so a blank page here would have no way back.
    return <Redirect href="/native-chat-settings" />
  }
  return <HostChatSettingsScreen key={hostId} hostId={hostId} onBack={() => router.back()} />
}
