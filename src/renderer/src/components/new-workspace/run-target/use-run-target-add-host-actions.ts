import { useMemo } from 'react'
import type { WslHostDistro } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { closingFirst } from './run-target-options'

/** Add host's actions open dialogs (or start a WSL host), so the picker closes before each runs. */
export function useRunTargetAddHostActions({
  close,
  onAddSshHost,
  onAddRemoteServer,
  onAddWslDistro
}: {
  close: () => void
  onAddSshHost?: () => void
  onAddRemoteServer?: () => void
  onAddWslDistro?: (distro: WslHostDistro) => void
}): {
  addSshHost: (() => void) | undefined
  addRemoteServer: (() => void) | undefined
  addWslDistro: ((distro: WslHostDistro) => void) | undefined
} {
  const addSshHost = useMemo(() => closingFirst(close, onAddSshHost), [close, onAddSshHost])
  const addRemoteServer = useMemo(
    () => closingFirst(close, onAddRemoteServer),
    [close, onAddRemoteServer]
  )
  const addWslDistro = useMemo(
    () =>
      onAddWslDistro
        ? (distro: WslHostDistro): void => {
            close()
            onAddWslDistro(distro)
          }
        : undefined,
    [close, onAddWslDistro]
  )
  return { addSshHost, addRemoteServer, addWslDistro }
}
