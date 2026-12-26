import { Monitor, Server } from 'lucide-react-native'
import { isRemoteExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

/** The desktop's own machine is a monitor, any other host a server, as on the desktop's run targets. */
export function HostKindIcon({
  hostId,
  size,
  color
}: {
  hostId: string | undefined
  size: number
  color?: string
}) {
  const colors = useMobileColors()
  // An absent id reads as local: an older host's row may omit it (its label pass fills it in).
  const Icon = isRemoteExecutionHostId(hostId) ? Server : Monitor
  return <Icon size={size} color={color ?? colors.textMuted} />
}
