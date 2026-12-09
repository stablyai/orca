import { useShallow } from 'zustand/react/shallow'
import {
  isWslHostRuntimeEnvironment,
  type PublicKnownRuntimeEnvironment
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { useAppStore } from '@/store'
import {
  useWslHostServerFilesMissing,
  useWslHostsEnabled,
  wslHostsAvailable
} from '@/runtime/hosts/wsl/use-wsl-hosts-enabled'
import { WslHostOrcaAccountNotice } from '../settings/wsl/hosts/WslHostOrcaAccountNotice'

const EMPTY_DISTROS: PublicKnownRuntimeEnvironment[] = []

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
  const readyWslDistros = useAppStore(
    useShallow((state) =>
      active
        ? state.runtimeEnvironments.filter(
            (env) =>
              isWslHostRuntimeEnvironment(env) && state.wslHostStatuses[env.id]?.state === 'ready'
          )
        : EMPTY_DISTROS
    )
  )
  if (!active || readyWslDistros.length === 0) {
    return null
  }
  return (
    <>
      {readyWslDistros.map((distro) => (
        <WslHostOrcaAccountNotice
          key={distro.id}
          environmentId={distro.id}
          hostName={distro.name}
          ready
          variant="card"
        />
      ))}
    </>
  )
}
