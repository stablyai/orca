import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type {
  AntigravityAccountState,
  AntigravityAccountTarget
} from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callAntigravityAccounts } from './runtime-antigravity-accounts-client'
import { agyLoginRevisions } from './agy-login-revision-store'
import type {
  AgyAccountListSequence,
  AgyAccountIdFallback,
  RefreshAgyAccountListOptions
} from './agy-account-list-store'

type Answer = {
  owner: RuntimeClientTarget
  target: AntigravityAccountTarget
  state: AntigravityAccountState
  sequence: AgyAccountListSequence
}

function currentLogin(owner: RuntimeClientTarget) {
  const frame = agyLoginRevisions.read(owner)
  return frame.kind === 'known' ? frame.state.login : null
}

export function useAgyMenuList(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget,
  active: boolean,
  captureSequence: () => AgyAccountListSequence
) {
  const [answer, setAnswer] = useState<Answer | null>(null)
  const pending = useRef<Promise<AntigravityAccountState | null> | null>(null)
  const queued = useRef(false)
  const current = useRef<(() => void) | null>(null)
  const refresh = useCallback(
    function read(
      options?: RefreshAgyAccountListOptions & { timeoutMs?: number }
    ): Promise<AntigravityAccountState | null> {
      if (!active || current.current !== read) {
        return Promise.resolve(null)
      }
      if (pending.current) {
        if (options?.fresh) {
          queued.current = true
        }
        return pending.current
      }
      // Fold same-turn invalidations into the read before capturing its revision.
      const request = Promise.resolve()
        .then(async () => {
          if (pending.current !== request) {
            return null
          }
          queued.current = false
          const sequence = captureSequence()
          const login = currentLogin(owner)
          const state = await callAntigravityAccounts(owner, target, 'List', undefined, {
            usageMenu: true,
            timeoutMs: options?.timeoutMs
          })
          if (
            pending.current !== request ||
            queued.current ||
            login !== currentLogin(owner) ||
            sequence.started < captureSequence().write
          ) {
            return null
          }
          setAnswer({ owner, target, sequence, state })
          return state
        })
        .catch(() => null)
        .finally(() => {
          if (pending.current !== request) {
            return
          }
          pending.current = null
          if (queued.current) {
            void read()
          }
        })
      pending.current = request
      return request
    },
    [active, owner, target, captureSequence]
  )
  useLayoutEffect(() => {
    current.current = refresh
    pending.current = null
    queued.current = false
    setAnswer(null)
    return () => {
      pending.current = null
      current.current = null
    }
  }, [refresh])

  return {
    answer: active && answer?.owner === owner && answer.target === target ? answer : null,
    refresh
  }
}

export const resolveAccountIds = (
  state: AntigravityAccountState | null,
  fallback?: AgyAccountIdFallback
) =>
  !state
    ? {
        activeAccountId: fallback?.activeAccountId ?? fallback?.liveAccountId ?? null,
        selectedAccountId: fallback?.selectedAccountId ?? fallback?.liveAccountId ?? null
      }
    : state.currentAccount?.unread === true
      ? {
          activeAccountId:
            state.activeAccountId ?? fallback?.liveAccountId ?? fallback?.activeAccountId ?? null,
          selectedAccountId:
            state.selectedAccountId ??
            fallback?.liveAccountId ??
            fallback?.selectedAccountId ??
            null
        }
      : { activeAccountId: state.activeAccountId, selectedAccountId: state.selectedAccountId }
