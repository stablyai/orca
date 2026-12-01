import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { AccountsSnapshot } from '../accounts/accounts-snapshot'
import {
  getZcodeResetCreditSuccessCopy,
  requestZcodeResetCredit,
  type ZcodeResetCreditType
} from './zcode-reset-credit'
import { useZcodeResetCreditCapability } from './zcode-reset-credit-capability'

type ZcodeResetCreditDialog = { title: string; message: string }
type ResetContext = {
  client: RpcClient | null
  scope: string | undefined
  ready: boolean
}
type ResetConfirmation = { resetType: ZcodeResetCreditType; context: ResetContext }

export function useZcodeResetCreditAction({
  client,
  connected,
  accountMutationBusy,
  confirmationScope,
  onSnapshot,
  onNotice
}: {
  client: RpcClient | null
  connected: boolean
  accountMutationBusy: boolean
  confirmationScope: string | undefined
  onSnapshot: (snapshot: AccountsSnapshot) => void
  onNotice: (notice: ZcodeResetCreditDialog) => void
}): {
  supported: boolean
  resetting: boolean
  confirmReset: (resetType: ZcodeResetCreditType) => void
  /** The pending confirmation prompt, or null when none is open. */
  confirmation: ZcodeResetCreditDialog | null
  acceptReset: () => void
  cancelReset: () => void
} {
  const t = useMobileTranslation()
  const capable = useZcodeResetCreditCapability(client, connected)
  const supported = capable && confirmationScope !== undefined
  const context = useMemo<ResetContext>(
    () => ({
      client,
      scope: confirmationScope,
      ready: supported && connected && !accountMutationBusy
    }),
    [client, confirmationScope, supported, connected, accountMutationBusy]
  )
  const currentContextRef = useRef<ResetContext | null>(null)
  useLayoutEffect(() => {
    currentContextRef.current = context
    return () => {
      currentContextRef.current = null
    }
  }, [context])
  const [resetting, setResetting] = useState(false)
  const [pending, setPending] = useState<ResetConfirmation | null>(null)
  const inFlightRef = useRef(false)

  const consume = useCallback(
    async (intent: ResetConfirmation) => {
      const target = intent.context
      if (
        target !== currentContextRef.current ||
        !target.ready ||
        !target.client ||
        !target.scope ||
        inFlightRef.current
      ) {
        return
      }
      inFlightRef.current = true
      setResetting(true)
      try {
        const snapshot = await requestZcodeResetCredit(
          target.client,
          intent.resetType,
          target.scope
        )
        if (currentContextRef.current === target) {
          onSnapshot(snapshot)
          onNotice(getZcodeResetCreditSuccessCopy(intent.resetType))
        }
      } catch (error) {
        if (currentContextRef.current === target) {
          onNotice({
            title: t('components.zcodeResetCredit.failed', 'Could not use the rate-limit reset'),
            message: error instanceof Error ? error.message : String(error)
          })
        }
      }
      inFlightRef.current = false
      if (currentContextRef.current !== null) {
        setResetting(false)
      }
    },
    [onNotice, onSnapshot, t]
  )

  const confirmReset = useCallback(
    (resetType: ZcodeResetCreditType) => {
      if (!context.ready || resetting || inFlightRef.current) {
        return
      }
      setPending({ resetType, context })
    },
    [context, resetting]
  )

  const acceptReset = useCallback(() => {
    setPending(null)
    if (pending !== null) {
      void consume(pending)
    }
  }, [pending, consume])
  const cancelReset = useCallback(() => setPending(null), [])
  const confirming = pending?.context === context && context.ready ? pending.resetType : null
  const confirmation: ZcodeResetCreditDialog | null =
    confirming === 'WEEK'
      ? {
          title: t('components.zcodeResetCredit.confirmWeekly', 'Use a weekly rate-limit reset?'),
          message: t(
            'components.zcodeResetCredit.confirmWeeklyMessage',
            'This spends one GLM Coding Plan weekly rate-limit reset on this account and resets its weekly usage window immediately.'
          )
        }
      : confirming === 'FIVE_HOUR'
        ? {
            title: t('components.zcodeResetCredit.confirm', 'Use a rate-limit reset?'),
            message: t(
              'components.zcodeResetCredit.confirmMessage',
              'This spends one GLM Coding Plan rate-limit reset on this account and resets its five-hour usage window immediately.'
            )
          }
        : null

  return {
    supported,
    resetting,
    confirmReset,
    confirmation,
    acceptReset,
    cancelReset
  }
}
