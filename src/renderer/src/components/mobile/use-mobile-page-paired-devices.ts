import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction
} from 'react'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useMobilePairingDevicePolling } from './pairing/mobile-pairing-device-polling'
import type { PairedMobileDevice } from './paired-mobile-devices'
import { toastPhoneNotRemoved, toastPhoneRemoved, useConfirmPhoneRemoval } from './phone-removal'
import type { StepIndex } from './MobileHero'
import {
  shouldShowPairedAfterDeviceRefresh,
  type MobilePageStage as FlowStage
} from './mobile-page-stage'
import {
  getPairedMobileDevicesSnapshot,
  replacePairedMobileDevices,
  usePairedMobileDevices
} from './paired-mobile-devices'

/** Asks, removes a phone and says how it went; `revokingDeviceIds` are the removals under way. */
function useRevokePhone({
  mountedRef,
  refreshDevices,
  showStage
}: {
  mountedRef: RefObject<boolean>
  refreshDevices: ReturnType<typeof usePairedMobileDevices>['refresh']
  showStage: (stage: FlowStage) => void
}): { revokingDeviceIds: readonly string[]; revokeDevice: (deviceId: string) => Promise<void> } {
  const [revokingDeviceIds, setRevokingDeviceIds] = useState<string[]>([])
  const revokingDeviceIdsRef = useRef(new Set<string>())
  const confirmRemoval = useConfirmPhoneRemoval()
  const revokeDevice = useCallback(
    async (deviceId: string) => {
      // Ref, not a state updater: React may defer the updater past this check.
      if (revokingDeviceIdsRef.current.has(deviceId)) {
        return
      }
      if (!(await confirmRemoval(getPairedMobileDevicesSnapshot(), deviceId))) {
        return
      }
      revokingDeviceIdsRef.current.add(deviceId)
      setRevokingDeviceIds((prev) => [...prev, deviceId])
      try {
        const { revoked, alreadyRevoked, ...signOut } = await window.api.mobile.revokeDevice({
          deviceId
        })
        // Neither flag is failure; do not refresh, announce success or route away.
        if (!revoked && !alreadyRevoked) {
          throw new Error('mobile.revokeDevice returned revoked=false')
        }
        // Once revoked, reload failure must still report success; remove from last-known devices rather than treating failed loading as an empty list.
        let remaining: readonly PairedMobileDevice[]
        try {
          remaining = await refreshDevices({ force: true })
        } catch (err) {
          console.error('mobile.listDevices failed after revoke', err)
          remaining = getPairedMobileDevicesSnapshot().filter((d) => d.deviceId !== deviceId)
          replacePairedMobileDevices(remaining)
        }
        if (mountedRef.current) {
          toastPhoneRemoved(signOut)
        }
        if (remaining.length === 0 && mountedRef.current) {
          showStage('intro')
        }
      } catch {
        if (mountedRef.current) {
          toastPhoneNotRemoved()
        }
      } finally {
        revokingDeviceIdsRef.current.delete(deviceId)
        if (mountedRef.current) {
          setRevokingDeviceIds((prev) => prev.filter((id) => id !== deviceId))
        }
      }
    },
    [confirmRemoval, mountedRef, refreshDevices, showStage]
  )
  return { revokingDeviceIds, revokeDevice }
}

export function useMobilePagePairedDevices({
  stepIdx,
  setStepIdx
}: {
  stepIdx: StepIndex
  setStepIdx: Dispatch<SetStateAction<StepIndex>>
}): {
  devices: readonly PairedMobileDevice[]
  stage: FlowStage | null
  revokingDeviceIds: readonly string[]
  enterFlow: () => void
  handleBack: () => void
  pairAnotherDevice: () => void
  revokeDevice: (deviceId: string) => Promise<void>
  showPairedDevices: (deviceCount: number) => void
} {
  // Wait for paired-device status before choosing a stage to avoid flashing the intro for returning users.
  const [stage, setStage] = useState<FlowStage | null>(null)
  const [deviceCountAtPairStart, setDeviceCountAtPairStart] = useState<number | null>(null)
  const mountedRef = useMountedRef()
  const stageRef = useRef<FlowStage | null>(null)
  const deviceCountAtPairStartRef = useRef<number | null>(null)
  const {
    devices,
    loaded,
    error,
    refresh: refreshDevices
  } = usePairedMobileDevices({ refreshOnMount: false })

  const setPairingDeviceBaseline = useCallback(
    (count: number | null): void => {
      deviceCountAtPairStartRef.current = count
      if (mountedRef.current) {
        setDeviceCountAtPairStart(count)
      }
    },
    [mountedRef]
  )

  const showStage = useCallback(
    (nextStage: FlowStage | null): void => {
      stageRef.current = nextStage
      if (mountedRef.current) {
        setStage(nextStage)
      }
    },
    [mountedRef]
  )

  const showPairedDevices = useCallback(
    (deviceCount: number): void => {
      // Set the polling baseline with the transition so a render/effect gap cannot stop polling.
      setPairingDeviceBaseline(deviceCount)
      showStage('paired')
    },
    [setPairingDeviceBaseline, showStage]
  )

  // The pairing screen polls, so an unreachable server logs once, not every round.
  const loadFailingRef = useRef(false)
  const loadDevices = useCallback(
    async (
      opts: {
        force?: boolean
      } = {}
    ): Promise<readonly PairedMobileDevice[]> => {
      try {
        const loaded = await refreshDevices(opts)
        loadFailingRef.current = false
        return loaded
      } catch (err) {
        if (!loadFailingRef.current) {
          console.error('mobile.listDevices failed', err)
        }
        loadFailingRef.current = true
        return getPairedMobileDevicesSnapshot()
      }
    },
    [refreshDevices]
  )

  // Any cache update (poll or main's devices-changed push) can complete a pairing started on this page.
  useEffect(() => {
    if (
      shouldShowPairedAfterDeviceRefresh({
        stage: stageRef.current,
        deviceCountAtPairStart: deviceCountAtPairStartRef.current,
        nextDeviceCount: devices.length
      })
    ) {
      showPairedDevices(devices.length)
    }
  }, [devices.length, showPairedDevices])

  // A phone can also be removed in another window or with `orca pair revoke`.
  useEffect(() => {
    if (!loaded || error) {
      return
    }
    if (stageRef.current === 'paired' && devices.length === 0) {
      showStage('intro')
    }
    const baseline = deviceCountAtPairStartRef.current
    if (stageRef.current === 'flow' && baseline !== null && devices.length < baseline) {
      setPairingDeviceBaseline(devices.length)
    }
  }, [devices.length, error, loaded, setPairingDeviceBaseline, showStage])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const initialDevices = await loadDevices()
      if (cancelled) {
        return
      }
      if (initialDevices.length > 0) {
        showPairedDevices(initialDevices.length)
      } else {
        showStage('intro')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [loadDevices, showPairedDevices, showStage])

  const { revokingDeviceIds, revokeDevice } = useRevokePhone({
    mountedRef,
    refreshDevices,
    showStage
  })

  const polledLoadDevices = useCallback(async () => {
    await loadDevices()
  }, [loadDevices])

  // Watch for completed pairings both while waiting for a QR scan and on the paired-device summary.
  useMobilePairingDevicePolling({
    enabled:
      ((stage === 'flow' && stepIdx === 1) || stage === 'paired') &&
      deviceCountAtPairStart !== null &&
      devices.length <= deviceCountAtPairStart,
    loadDevices: polledLoadDevices
  })

  const enterFlow = (): void => {
    setStepIdx(0)
    setPairingDeviceBaseline(devices.length)
    showStage('flow')
  }

  const pairAnotherDevice = (): void => {
    setStepIdx(1)
    setPairingDeviceBaseline(devices.length)
    showStage('flow')
  }

  const handleBack = (): void => {
    if (stepIdx === 1) {
      setStepIdx(0)
    } else if (devices.length > 0) {
      // Back from pairing another device returns to the existing paired summary.
      showPairedDevices(devices.length)
    } else {
      showStage('intro')
    }
  }

  return {
    devices,
    stage,
    revokingDeviceIds,
    enterFlow,
    handleBack,
    pairAnotherDevice,
    revokeDevice,
    showPairedDevices
  }
}
