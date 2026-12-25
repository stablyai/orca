import { useCallback, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { emulatorErrorText } from '@/lib/simulator/launch/emulator-error-copy'
import { emulatorRuntimeTarget } from '@/lib/simulator/runtime/emulator-runtime-target'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'

export type DuoHinge = 0 | 130 | 180

export function useDuoFold(worktreeId: string, wsUrl?: string, deviceId?: string) {
  const t = useTranslate()
  const [hinge, setHinge] = useState<{ url: string; degrees: number } | null>(null)
  const onHingeChange = useCallback(
    (degrees?: number) => {
      setHinge(wsUrl && degrees !== undefined ? { url: wsUrl, degrees } : null)
    },
    [wsUrl]
  )
  const hingeDegrees = hinge && hinge.url === wsUrl && deviceId ? hinge.degrees : undefined
  const pending = useRef(new Map<string, DuoHinge>())
  const [pendingByUrl, setPendingByUrl] = useState<ReadonlyMap<string, DuoHinge>>(() => new Map())
  const foldingTo = wsUrl ? pendingByUrl.get(wsUrl) : undefined

  const markPending = (url: string, angle?: DuoHinge) => {
    if (angle === undefined) {
      pending.current.delete(url)
    } else {
      pending.current.set(url, angle)
    }
    setPendingByUrl(new Map(pending.current))
  }

  const sendFold = async (hinge: DuoHinge) => {
    if (!wsUrl || !deviceId || hingeDegrees === undefined || pending.current.has(wsUrl)) {
      return
    }
    markPending(wsUrl, hinge)
    try {
      await callRuntimeRpc(emulatorRuntimeTarget(worktreeId), 'emulator.exec', {
        device: deviceId,
        command: `fold ${hinge}`,
        worktree: worktreeId
      })
    } catch (error) {
      toast.error(
        emulatorErrorText(error, t('emulator.pane.poseFailed', 'Could not change device position.'))
      )
    }
    markPending(wsUrl)
  }

  return { sendFold, foldingTo, hingeDegrees, onHingeChange }
}
