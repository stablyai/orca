import { useMemo, useState } from 'react'
import { useShownHosts } from '../../account/computers/use-account-computers'
import { useRouteHandoff } from '../../navigation/route-handoff'
import { useFocusedSettingsHostClients } from '../settings-host-client-connections'
import VoiceSettingsScreen from '../voice-settings-screen'
import { nativeVoiceSettingsOperations } from '../native-voice-settings-operations'

export default function VoiceSettingsPage() {
  const router = useRouteHandoff()
  // Null until the first read, so a paired phone never flashes "connect a desktop".
  const hosts = useShownHosts()
  const hostIds = useMemo(() => (hosts ?? []).map((host) => host.id), [hosts])
  const { clients, focused } = useFocusedSettingsHostClients(hostIds)
  const connected = clients.find((entry) => entry.state === 'connected')
  const client = connected?.client ?? null
  const connecting =
    !connected &&
    (hosts === null ||
      (hosts.length > 0 &&
        (clients.length === 0 ||
          clients.some(
            (entry) => entry.state !== 'disconnected' && entry.state !== 'auth-failed'
          ))))
  // Keep the last desktop through reconnects; a different desktop remounts the screen.
  const [screenHostId, setScreenHostId] = useState(connected?.hostId)
  if (connected && connected.hostId !== screenHostId) {
    setScreenHostId(connected.hostId)
  }
  const operations = useMemo(
    () => (client ? nativeVoiceSettingsOperations(client) : null),
    [client]
  )
  return (
    // Remount per desktop so a late reply from the previous one cannot land on this screen.
    <VoiceSettingsScreen
      key={screenHostId}
      operations={operations}
      {...(screenHostId ? { hostId: screenHostId } : {})}
      hostName={hosts?.find((host) => host.id === screenHostId)?.name}
      connecting={connecting}
      focused={focused}
      onBack={() => router.back()}
    />
  )
}
