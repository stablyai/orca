import { useShallow } from 'zustand/react/shallow'
import { isWslHostRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { useAppStore } from '@/store/index'
import {
  useWslHostServerFilesMissing,
  useWslHostsEnabled,
  wslHostsAvailable
} from '@/runtime/hosts/wsl/use-wsl-hosts-enabled'
import { WslHostOrcaAccountNotice } from '../settings/wsl/hosts/WslHostOrcaAccountNotice'

/** Settings → Mobile warning for ready managed WSL hosts that are signed out of Orca Relay. */
export function WslHostsSignedOutMobileNotice({
  visible
}: {
  visible: boolean
}): React.JSX.Element | null {
  const enabled = useWslHostsEnabled()
  const serverFilesMissing = useWslHostServerFilesMissing()
  const active = visible && wslHostsAvailable() && enabled && !serverFilesMissing
  // Return stable environment refs from runtimeEnvironments so useShallow skips unrelated store writes.
  const readyWslHosts = useAppStore(
    useShallow((state) =>
      active
        ? state.runtimeEnvironments.filter(
            (env) =>
              isWslHostRuntimeEnvironment(env) && state.wslHostStatuses[env.id]?.state === 'ready'
          )
        : []
    )
  )
  if (!active || readyWslHosts.length === 0) {
    return null
  }
  return (
    <>
      {readyWslHosts.map((host) => (
        <WslHostOrcaAccountNotice
          key={host.id}
          environmentId={host.id}
          hostName={host.name}
          ready
          variant="card"
        />
      ))}
    </>
  )
}
