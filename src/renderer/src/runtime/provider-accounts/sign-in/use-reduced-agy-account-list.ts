import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type {
  AntigravityAccountState,
  AntigravityAccountTarget
} from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { sharedPromiseSettlementWaiters } from '../../../../../shared/concurrency/promise-settlement-waiters'
import {
  ANTIGRAVITY_LIST_TIMEOUT_MS,
  callAntigravityAccounts
} from './runtime-antigravity-accounts-client'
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

function needsReread(next: { deadline?: number } | null, now: number): boolean {
  return next !== null && (next.deadline === undefined || next.deadline > now)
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
  const queued = useRef<{ deadline?: number } | null>(null)
  const controller = useRef<AbortController | null>(null)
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
          // A real login change supersedes a missing-frame fallback.
          if (options.timeoutMs === undefined) {
            queued.current = {}
          } else if (!queued.current) {
            queued.current = { deadline: performance.now() + options.timeoutMs }
          }
        }
        return pending.current
      }
      // Fold same-turn invalidations into the read before capturing its revision.
      let evaluatedAt: number | undefined
      const request = Promise.resolve()
        .then(async () => {
          if (pending.current !== request) {
            return null
          }
          queued.current = null
          const sequence = captureSequence()
          const login = currentLogin(owner)
          const abort = new AbortController()
          controller.current = abort
          const reply = callAntigravityAccounts(owner, target, 'List', undefined, {
            usageMenu: true,
            timeoutMs: options?.timeoutMs
          })
          const state = await sharedPromiseSettlementWaiters(reply).wait({
            signal: abort.signal,
            timeoutMs: options?.timeoutMs ?? ANTIGRAVITY_LIST_TIMEOUT_MS
          })
          evaluatedAt = performance.now()
          if (
            pending.current !== request ||
            needsReread(queued.current, evaluatedAt) ||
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
          controller.current = null
          const next = queued.current
          queued.current = null
          if (next) {
            const timeoutMs =
              next.deadline === undefined
                ? undefined
                : next.deadline - (evaluatedAt ?? performance.now())
            if (timeoutMs === undefined || timeoutMs > 0) {
              void read({ timeoutMs })
            }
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
    queued.current = null
    setAnswer(null)
    return () => {
      pending.current = null
      current.current = null
      controller.current?.abort()
      controller.current = null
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
    : state.currentAccount?.unread === true && !state.signedOutAccountIds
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
