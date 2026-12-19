import { StructuredAgentSessionInputNotAdmitted } from '../agent-session-wire/delivery/structured-agent-session-input-admission'
import { agentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'

export function rejectPartialContext(): never {
  throw new StructuredAgentSessionInputNotAdmitted({
    state: 'rejected',
    ...agentSessionFailureWords(agentSessionFailureFact('hostFault', { neverReachedAgent: true }), {
      surface: 'rejection'
    })
  })
}

export type McpAppModelContextSend = Disposable & { readonly text: string; delivered: () => void }

type DispatchEntry = { owner: { pins: number }; writers: number; quoted: string }

export function reserveContextEntries<T extends DispatchEntry>(
  selected: Map<string, T>,
  latest: Map<string, T>,
  current: () => boolean
): McpAppModelContextSend {
  for (const entry of selected.values()) {
    entry.owner.pins++
    entry.writers++
  }
  let read = false
  let closed = false
  return {
    get text() {
      read = !closed && current()
      if (!read) {
        return ''
      }
      for (const [key, previous] of selected) {
        const next = latest.get(key)
        if (next === previous) {
          continue
        }
        previous.writers--
        if (next?.owner === previous.owner) {
          next.writers++
          selected.set(key, next)
        } else {
          previous.owner.pins--
          selected.delete(key)
        }
      }
      return [...selected.values()].map((entry) => entry.quoted).join('\n\n')
    },
    delivered() {
      if (read && !closed) {
        for (const [key, entry] of selected) {
          if (latest.get(key) === entry) {
            latest.delete(key)
          }
        }
      }
      closed = true
    },
    [Symbol.dispose]() {
      closed = true
      for (const entry of selected.values()) {
        entry.owner.pins--
        entry.writers--
      }
      selected.clear()
    }
  }
}
