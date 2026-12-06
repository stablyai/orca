import { useLocalSearchParams, useRouter } from 'expo-router'
import HostChatSettingsScreen from '../src/settings/host-chat-settings-screen'

export default function HostChatSettingsRoute() {
  const router = useRouter()
  const { hostId } = useLocalSearchParams<{ hostId?: string }>()
  if (typeof hostId !== 'string' || hostId.length === 0) {
    return null
  }
  return <HostChatSettingsScreen key={hostId} hostId={hostId} onBack={() => router.back()} />
}
