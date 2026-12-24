import { emulatorRuntimeTarget } from '@/lib/simulator/runtime/emulator-runtime-target'
import { useCallback, useEffect, useRef, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { emulatorErrorText } from '@/lib/simulator/launch/emulator-error-copy'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { EMULATOR_FAILURE_COPY } from '../../../../../shared/emulator/emulator-failure-copy'

const INTERACTION_RECHECK_MS = 5_000

type InputBlock = { target: string; attachKey: string | undefined; message: string }

// Pane touches go straight to the helper socket, and Device Hub can take input over mid-session.
// attachKey changes on every attach, so reattaching the same device after the fix rechecks.
export function useEmulatorInputCheck(
  worktreeId: string,
  liveTarget: string | null,
  attachKey: string | undefined
) {
  const [blocked, setBlocked] = useState<InputBlock | null>(null)
  const lastCheckAtRef = useRef(0)
  const latestCheckRef = useRef(0)

  const runCheck = useCallback(async () => {
    if (!liveTarget) {
      return
    }
    const checkId = ++latestCheckRef.current
    lastCheckAtRef.current = Date.now()
    let next: InputBlock | null = null
    try {
      await callRuntimeRpc(emulatorRuntimeTarget(worktreeId), 'emulator.checkInput', {
        worktree: worktreeId
      })
    } catch (error) {
      if (!hasRuntimeRpcErrorCode(error, 'emulator_input_blocked')) {
        return
      }
      next = {
        target: liveTarget,
        attachKey,
        message: emulatorErrorText(error, EMULATOR_FAILURE_COPY.deviceHubInputBlocked)
      }
    }
    // A slower check from a previous attach must not overwrite a newer answer.
    if (checkId === latestCheckRef.current) {
      setBlocked(next)
    }
  }, [attachKey, liveTarget, worktreeId])

  useEffect(() => {
    void runCheck()
  }, [runCheck])

  const checkOnInteraction = useCallback(() => {
    if (Date.now() - lastCheckAtRef.current >= INTERACTION_RECHECK_MS) {
      void runCheck()
    }
  }, [runCheck])

  return {
    // A new attach may reuse the stream address, and starts unblocked until its own check answers.
    inputError:
      blocked?.target === liveTarget && blocked.attachKey === attachKey ? blocked.message : null,
    checkOnInteraction,
    checkNow: runCheck
  }
}
