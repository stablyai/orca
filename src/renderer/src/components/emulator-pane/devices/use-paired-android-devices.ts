import { useCallback, useRef, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useAppStore } from '@/store/index'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { emulatorRuntimeTarget } from '@/lib/simulator/runtime/emulator-runtime-target'
import {
  androidProjectContext,
  pairedAndroidId
} from '@/lib/simulator/runtime/paired-android-project'
import { toSimulatorDeviceRows, type RawEmulatorDevice } from './emulator-device-row-mapping'
import type { SimulatorDeviceRow } from '../session/emulator-pane-types'

export function usePairedAndroidDevices(worktreeId: string) {
  const [result, setResult] = useState<{ workspace: string; rows: SimulatorDeviceRow[] }>({
    workspace: worktreeId,
    rows: []
  })
  const discovery = useAppStoreKey('settings')?.discoverPairedEmulators !== false
  const request = useRef(0)
  const refresh = useCallback(async () => {
    const generation = ++request.current
    const workspaceHost = emulatorRuntimeTarget(worktreeId)
    if (!discovery) {
      return
    }
    const hosts = useAppStore
      .getState()
      .runtimeEnvironments.filter(
        (host) => workspaceHost.kind !== 'environment' || host.id !== workspaceHost.environmentId
      )
    setResult((current) => {
      const rows =
        current.workspace === worktreeId
          ? current.rows.filter((row) => hosts.some((h) => h.id === row.environmentId))
          : []
      return { workspace: worktreeId, rows }
    })
    await Promise.all(
      hosts.map(async (host) => {
        const update = (devices: RawEmulatorDevice[]) => {
          if (request.current !== generation) {
            return
          }
          const next = toSimulatorDeviceRows(devices).map((row) => ({
            ...row,
            udid: pairedAndroidId(host.id, row.udid),
            environmentId: host.id,
            viaHost: host.name
          }))
          setResult((current) => ({
            workspace: worktreeId,
            rows: [...current.rows.filter((row) => row.environmentId !== host.id), ...next]
          }))
        }
        await callRuntimeRpc<RawEmulatorDevice[]>(
          { kind: 'environment', environmentId: host.id },
          'emulator.projectDevices',
          androidProjectContext(worktreeId),
          { background: true, timeoutMs: 10_000 }
        ).then(update, () => update([]))
      })
    )
  }, [worktreeId, discovery])
  return { rows: discovery && result.workspace === worktreeId ? result.rows : [], refresh }
}
