import { useEffect, useMemo, useState } from 'react'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import type { QuiboCloudSession } from '../../../../shared/quibo/cloud-session'
import { listQuiboCloudSessionsRpc } from './quibo-runtime-client'
import type { QuiboComputerOption } from './quibo-shell-types'

const POLL_MS = 15_000

export type QuiboCloudSessionsByComputer = Readonly<Record<string, readonly QuiboCloudSession[]>>

/** Each connected computer's recorded cloud sessions, read while `enabled`. */
export function useQuiboCloudSessions(
  computers: readonly QuiboComputerOption[],
  enabled: boolean
): QuiboCloudSessionsByComputer {
  const [byComputer, setByComputer] = useState<QuiboCloudSessionsByComputer>({})
  const connected = useMemo(
    () => computers.filter((c) => !c.isAllMachines && c.connection === 'connected'),
    [computers]
  )

  useEffect(() => {
    if (!enabled) {
      return
    }
    let stopped = false
    const read = (): void => {
      for (const { id, target } of connected) {
        // A failed read keeps the last list; an older host has no such list to read.
        void listQuiboCloudSessionsRpc(target).then(
          (sessions) => {
            if (!stopped) {
              setByComputer((prev) => ({ ...prev, [id]: sessions }))
            }
          },
          () => {}
        )
      }
    }
    read()
    const uninstall = installWindowVisibilityInterval({
      run: read,
      intervalMs: POLL_MS,
      slowWhileUnfocused: true
    })
    return () => {
      stopped = true
      uninstall()
    }
  }, [connected, enabled])

  return useMemo(
    () => Object.fromEntries(connected.map(({ id }) => [id, byComputer[id] ?? []])),
    [connected, byComputer]
  )
}
