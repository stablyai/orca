import { useMemo, useState } from 'react'
import { useShownHosts } from '../../account/computers/use-account-computers'
import { useRouteHandoff } from '../../navigation/route-handoff'
import { useFocusedSettingsHostClients } from '../settings-host-client-connections'
import { useRpcClientContext } from '../../transport/connection/client-context'
import VoiceSettingsScreen from '../voice-settings-screen'
import { nativeVoiceSettingsOperations } from '../native-voice-settings-operations'

export default function VoiceSettingsPage() {
  const router = useRouteHandoff()
  const connections = useRpcClientContext()
  // Null until the first read, so a paired phone never flashes "Pair a computer".
  const hosts = useShownHosts()
  const hostIds = useMemo(() => (hosts ?? []).map((host) => host.id), [hosts])
  const { clients, offline, focused } = useFocusedSettingsHostClients(hostIds)
  const connected = clients.filter((entry) => entry.state === 'connected')
  const [screenHostId, setScreenHostId] = useState(connected[0]?.hostId)
  // Another computer takes over only once this one is gone: a change must not land on the wrong one.
  const kept =
    hosts?.some((host) => host.id === screenHostId && !offline.has(host.id)) ||
    connected.length === 0
  const nextHostId =
    (kept ? screenHostId : undefined) ??
    connected[0]?.hostId ??
    (hosts?.length === 1 ? hosts[0]?.id : undefined)
  if (nextHostId !== screenHostId) {
    setScreenHostId(nextHostId)
  }
  const client = connected.find((entry) => entry.hostId === nextHostId)?.client ?? null
  const connecting = !client && (hosts === null || hosts.some((host) => !offline.has(host.id)))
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
      offlineComputers={hosts ?? []}
      onReconnect={() => hostIds.forEach((id) => void connections.forceReconnect?.(id))}
      onPair={() => router.push('/pair-scan')}
      focused={focused}
      onBack={() => router.back()}
    />
  )
}
