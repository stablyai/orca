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

export type McpAppModelContextSend = Disposable & {
  readonly text: string
  checkAdmission(): void
  delivered(): void
}

type DispatchEntry = { id: string; owner: { pins: number; writer?: string }; quoted: string }

export function reserveContextEntries<T extends DispatchEntry>(
  selected: Map<string, T>,
  latest: Map<string, T>,
  {
    checkAdmission,
    current,
    onDelivered
  }: { checkAdmission(): void; current(): boolean; onDelivered(): void }
): McpAppModelContextSend {
  // A same-view update can replace the entry until transport reads it. Claim the whole view.
  for (const entry of selected.values()) {
    if (entry.owner.writer) {
      rejectPartialContext()
    }
  }
  for (const entry of selected.values()) {
    entry.owner.pins++
    entry.owner.writer = entry.id
  }
  let read = false
  function release() {
    for (const entry of selected.values()) {
      entry.owner.pins--
      delete entry.owner.writer
    }
    selected.clear()
  }
  return {
    checkAdmission,
    // After admission a pending rewind has not yet revoked the current view.
    get text() {
      read = selected.size > 0 && current()
      if (!read) {
        return ''
      }
      for (const [key, previous] of selected) {
        const next = latest.get(key)
        if (next === previous) {
          continue
        }
        if (next?.owner === previous.owner) {
          next.owner.writer = next.id
          selected.set(key, next)
        } else {
          previous.owner.pins--
          delete previous.owner.writer
          selected.delete(key)
        }
      }
      return [...selected.values()].map((entry) => entry.quoted).join('\n\n')
    },
    delivered() {
      if (read) {
        for (const [key, entry] of selected) {
          if (latest.get(key) === entry) {
            latest.delete(key)
          }
        }
      }
      release()
      onDelivered()
    },
    [Symbol.dispose]: release
  }
}
