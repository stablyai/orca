import { useEffect, useState } from 'react'
import { AppState } from 'react-native'
import {
  accessBlock,
  readMobilePolicy,
  unavailablePolicy,
  updateMobilePolicy,
  type MobilePolicy
} from './access-events'
import {
  getEnterpriseIdentity,
  subscribeEnterpriseIdentity,
  type EnterpriseIdentity
} from './identity'
import { getManagedConfig, subscribeManagedConfig } from './managed-config'

type AccessState = { policy: MobilePolicy; identity: EnterpriseIdentity | null }

export function useMobileAccess() {
  const [state, setState] = useState<AccessState | null>(null)
  const [retry, setRetry] = useState(0)
  const [now, setNow] = useState(Date.now)

  useEffect(() => {
    let generation = 0
    let current: AccessState | null = null
    let lastRefresh = 0

    function commit(next: AccessState | null) {
      current = next
      updateMobilePolicy(next?.policy ?? unavailablePolicy)
      setNow(Date.now())
      setState(next)
    }

    async function check(force: boolean) {
      const ticket = ++generation
      const policy = await getManagedConfig()
        .then(readMobilePolicy)
        .catch(() => unavailablePolicy)
      if (ticket !== generation) {
        return
      }
      if (policy.status === 'invalid') {
        commit({ policy, identity: null })
        return
      }
      const changed = JSON.stringify(current?.policy) !== JSON.stringify(policy)
      const managed = policy.status === 'active' && policy.policy.requireSignIn
      if (changed) {
        commit(null)
      }
      if (!changed && (!managed || (!force && Date.now() - lastRefresh < 300_000))) {
        return
      }
      updateMobilePolicy(policy)
      let identity: EnterpriseIdentity | null
      try {
        identity = await getEnterpriseIdentity({ forceRefresh: managed })
      } catch {
        // Only the identity layer's transient failures may use the offline grace period.
        identity = await getEnterpriseIdentity().catch(() => null)
      }
      if (ticket !== generation) {
        return
      }
      lastRefresh = Date.now()
      commit({ policy, identity })
    }

    const unsubscribe = subscribeEnterpriseIdentity((identity) => {
      if (current) {
        lastRefresh = Date.now()
        generation++
        commit({ policy: current.policy, identity })
      }
    })
    const stopPolicy = subscribeManagedConfig(() => {
      commit(null)
      void check(true)
    })
    const appState = AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        if (current && accessBlock(current.policy, current.identity, Date.now()) === 'expired') {
          commit({ ...current })
        }
        void check(true)
      }
    })
    const timer = setInterval(() => {
      void check(false)
    }, 60_000)
    void check(true)
    return () => {
      generation++
      clearInterval(timer)
      appState.remove()
      unsubscribe()
      stopPolicy()
      updateMobilePolicy(unavailablePolicy)
    }
  }, [retry])

  useEffect(() => {
    if (
      state?.policy.status !== 'active' ||
      !state.policy.policy.requireSignIn ||
      !state.identity
    ) {
      return
    }
    const deadline = state.identity.verifiedAt + state.policy.policy.offlineGraceHours * 3_600_000
    const remaining = deadline - now
    if (remaining <= 0) {
      return
    }
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.max(1, Math.min(deadline - Date.now() + 1, 2_147_483_647))
    )
    return () => clearTimeout(timer)
  }, [state, now])

  return {
    state,
    block: state ? accessBlock(state.policy, state.identity, now) : 'pending',
    retry: () => {
      setState(null)
      setRetry((value) => value + 1)
    }
  } as const
}
