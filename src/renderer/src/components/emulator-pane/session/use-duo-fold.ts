import { useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { emulatorErrorText } from '@/lib/simulator/launch/emulator-error-copy'
import { emulatorRuntimeTarget } from '@/lib/simulator/runtime/emulator-runtime-target'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'

export type DuoHinge = 0 | 130 | 180

export function useDuoFold(worktreeId: string, wsUrl?: string) {
  const t = useTranslate()
  const [pendingUrl, setPendingUrl] = useState<string | null>(null)
  const folding = pendingUrl === wsUrl

  const sendFold = async (hinge: DuoHinge) => {
    if (!wsUrl || folding) {
      return
    }
    setPendingUrl(wsUrl)
    try {
      await callRuntimeRpc(emulatorRuntimeTarget(worktreeId), 'emulator.exec', {
        command: `fold ${hinge}`,
        worktree: worktreeId
      })
    } catch (error) {
      toast.error(
        emulatorErrorText(error, t('emulator.pane.poseFailed', 'Could not change device position.'))
      )
    }
    setPendingUrl((current) => (current === wsUrl ? null : current))
  }

  return { sendFold, folding }
}
