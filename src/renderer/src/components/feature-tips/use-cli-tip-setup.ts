import { useEffect, useRef, useState } from 'react'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { setUpCliFromFeatureTip, type CliTipTelemetrySource } from './set-up-cli-from-feature-tip'

/** The command line tip's setup: one install at a time counts, and none after the tip closes. */
export function useCliTipSetup({
  activeModal,
  setBusy,
  onNeedsAttention
}: {
  activeModal: string
  setBusy: (busy: boolean) => void
  onNeedsAttention: () => void
}): {
  skillTerminalOpen: boolean
  start: (source: CliTipTelemetrySource) => Promise<void>
  cancel: () => void
} {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const activeModalRef = useRef(activeModal)
  const requestIdRef = useRef(0)
  const [skillTerminalOpen, setSkillTerminalOpen] = useState(false)

  useEffect(() => {
    activeModalRef.current = activeModal
  }, [activeModal])

  const start = async (source: CliTipTelemetrySource): Promise<void> => {
    const requestId = requestIdRef.current + 1
    requestIdRef.current = requestId
    await setUpCliFromFeatureTip({
      source,
      t,
      // Closing the lazily mounted tip does not unmount it, so a dismissed install may still finish.
      stillWanted: () =>
        mountedRef.current &&
        activeModalRef.current === 'feature-tips' &&
        requestIdRef.current === requestId,
      setBusy,
      onInstalled: () => setSkillTerminalOpen(true),
      onNeedsAttention
    })
  }
  const cancel = (): void => {
    requestIdRef.current += 1
    setSkillTerminalOpen(false)
  }

  return { skillTerminalOpen, start, cancel }
}
