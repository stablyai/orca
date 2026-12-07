import { useLocalSearchParams, useRouter } from 'expo-router'
import HostTerminalThemeScreen from '../src/settings/host-terminal-theme-screen'

export default function HostTerminalThemeRoute() {
  const router = useRouter()
  const { hostId } = useLocalSearchParams<{ hostId?: string }>()
  if (typeof hostId !== 'string' || hostId.length === 0) {
    return null
  }
  return <HostTerminalThemeScreen key={hostId} hostId={hostId} onBack={() => router.back()} />
}
