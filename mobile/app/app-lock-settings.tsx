import { useRouter } from 'expo-router'
import { AppLockSettingsScreen } from '../src/settings/app-lock-settings-screen'

export default function AppLockSettingsRoute() {
  const router = useRouter()
  return <AppLockSettingsScreen onBack={() => router.back()} />
}
