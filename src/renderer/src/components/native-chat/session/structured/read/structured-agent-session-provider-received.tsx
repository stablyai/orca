import { createContext, useCallback, useContext, useSyncExternalStore } from 'react'
import {
  providerReceivedCap,
  validProviderReceived,
  type AgentSessionProviderReceived
} from '../../../../../../../shared/agent-session/view/live-read/agent-session-provider-received'
import { parseAgentJournalItemKey } from '../../../../../../../shared/agent-session/journal/agent-session-journal-item-key'

export function createStructuredProviderReceipts(
  heldTerminal: (id: string) => boolean,
  restate: () => void
) {
  const listeners = new Map<number, Set<() => void>>()
  let facts = new Set<number>()
  let attached = 0
  let cap = 0
  let agent: string | undefined
  const notify = (key: number) => listeners.get(key)?.forEach((listener) => listener())
  const clear = () => {
    const prior = facts
    facts = new Set()
    prior.forEach(notify)
  }
  return {
    attach(provider: string) {
      const nextCap = providerReceivedCap(provider)
      if (!nextCap) {
        return undefined
      }
      cap = nextCap
      agent = provider === 'claude' ? 'Claude' : 'Codex'
      if (++attached === 1) {
        restate()
      }
      return () => {
        if (--attached === 0) {
          clear()
        }
      }
    },
    clear,
    apply(hint: AgentSessionProviderReceived | undefined) {
      if (!attached || !hint || !validProviderReceived(hint, cap)) {
        return
      }
      const prior = facts
      if ('full' in hint) {
        facts = new Set(hint.full)
        prior.forEach((key) => !facts.has(key) && notify(key))
        facts.forEach((key) => !prior.has(key) && notify(key))
      } else {
        hint.remove?.forEach((key) => facts.delete(key) && notify(key))
        hint.add?.forEach((key) => {
          if (facts.size < cap && !facts.has(key)) {
            facts.add(key)
            notify(key)
          }
        })
      }
    },
    received(key: number, itemId: string) {
      const identity = facts.has(key) ? parseAgentJournalItemKey(itemId) : null
      return identity?.provider === 'orca' && !heldTerminal(identity.clientMessageId)
        ? agent
        : undefined
    },
    subscribe(key: number, listener: () => void) {
      const keyed = listeners.get(key) ?? new Set()
      keyed.add(listener)
      listeners.set(key, keyed)
      return () => {
        keyed.delete(listener)
        if (keyed.size === 0) {
          listeners.delete(key)
        }
      }
    }
  }
}

export const StructuredProviderReceivedContext = createContext<ReturnType<
  typeof createStructuredProviderReceipts
> | null>(null)

export function useStructuredProviderReceived(
  itemId: string,
  sequence?: number
): string | undefined {
  const context = useContext(StructuredProviderReceivedContext)
  const subscribe = useCallback(
    (listener: () => void) => (sequence && context?.subscribe(sequence, listener)) || (() => {}),
    [context, sequence]
  )
  return useSyncExternalStore(subscribe, () =>
    sequence ? context?.received(sequence, itemId) : undefined
  )
}
