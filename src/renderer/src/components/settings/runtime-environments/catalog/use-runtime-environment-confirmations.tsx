import { useRef, useState, type RefObject } from 'react'
import type { PublicKnownRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { isRuntimeEnvironmentRemovalBlocked } from './runtime-environment-host-details'
import {
  RuntimeEnvironmentRemoveDialog,
  RuntimeEnvironmentSwitchDialog
} from './runtime-environment-dialogs'
import type { useRuntimeEnvironmentConnectionActions } from './use-runtime-environment-connection-actions'
import type { useRuntimeEnvironmentMutationActions } from './use-runtime-environment-mutation-actions'

export function useRuntimeEnvironmentConfirmations({
  connections,
  mutations,
  activeEnvironmentId,
  mountedRef,
  getEnvironmentLabel,
  addButtonRef
}: {
  connections: ReturnType<typeof useRuntimeEnvironmentConnectionActions>
  mutations: ReturnType<typeof useRuntimeEnvironmentMutationActions>
  activeEnvironmentId: string | null | undefined
  mountedRef: RefObject<boolean>
  getEnvironmentLabel: (value: string) => string
  addButtonRef: RefObject<HTMLButtonElement | null>
}) {
  const { switchingValue, switchError, setSwitchError, switchToValue } = connections
  const { removingId, removeError, setRemoveError, removeEnvironment } = mutations
  const [pendingSwitchValue, setPendingSwitchValue] = useState<string | null>(null)
  const switchTriggerRef = useRef<HTMLButtonElement | null>(null)
  const [pendingRemove, setPendingRemove] = useState<PublicKnownRuntimeEnvironment | null>(null)
  const removingActiveServer = pendingRemove
    ? isRuntimeEnvironmentRemovalBlocked(activeEnvironmentId, pendingRemove.id)
    : false
  const confirmSwitch = (): void => {
    const value = pendingSwitchValue
    if (!value) {
      return
    }
    void switchToValue(value).then((switched) => {
      if (switched && mountedRef.current) {
        setPendingSwitchValue(null)
      }
    })
  }
  const requestSwitch = (value: string, trigger: HTMLButtonElement | null): void => {
    switchTriggerRef.current = trigger
    setSwitchError(null)
    setPendingSwitchValue(value)
  }
  const confirmRemove = (): void => {
    const environment = pendingRemove
    if (!environment) {
      return
    }
    void removeEnvironment(environment).then((removed) => {
      if (removed && mountedRef.current) {
        setPendingRemove(null)
      }
    })
  }

  const requestRemove = (environment: PublicKnownRuntimeEnvironment): void => {
    setRemoveError(null)
    setPendingRemove(environment)
  }
  const confirmations = (
    <>
      <RuntimeEnvironmentSwitchDialog
        pendingSwitchValue={pendingSwitchValue}
        switchingValue={switchingValue}
        switchError={switchError}
        getEnvironmentLabel={getEnvironmentLabel}
        onCloseAutoFocus={(event) => {
          const trigger = switchTriggerRef.current
          switchTriggerRef.current = null
          const target = trigger?.isConnected ? trigger : addButtonRef.current
          if (!event.defaultPrevented && target?.isConnected) {
            event.preventDefault()
            target.focus()
          }
        }}
        onOpenChange={(open) => {
          if (!open && switchingValue === null) {
            setSwitchError(null)
            setPendingSwitchValue(null)
          }
        }}
        onCancel={() => {
          setSwitchError(null)
          setPendingSwitchValue(null)
        }}
        onConfirm={confirmSwitch}
      />

      <RuntimeEnvironmentRemoveDialog
        pendingRemove={pendingRemove}
        removingId={removingId}
        removeError={removeError}
        removingActiveServer={removingActiveServer}
        onOpenChange={(open) => {
          if (!open && removingId === null) {
            setRemoveError(null)
            setPendingRemove(null)
          }
        }}
        onCancel={() => {
          setRemoveError(null)
          setPendingRemove(null)
        }}
        onConfirm={confirmRemove}
      />
    </>
  )
  return { requestSwitch, requestRemove, confirmations }
}
