// A thread asks which session runs a chat now on every due line; a long /clear chain is walked once,
// and an unrelated lineage change costs a step past the end found, not the walk again.
import { expect, it } from 'vitest'
import type { AgentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { createThreadStatusSessionResolver } from './thread-status-session'

function lineageStore() {
  const next = new Map<string, string | null>()
  let revision = {}
  let reads = 0
  const store = {
    getRecord: (sessionId: string): AgentSessionConversationView | null => {
      reads += 1
      if (!next.has(sessionId)) {
        return null
      }
      const successor = next.get(sessionId)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the walk reads only the /clear pointer
      return {
        sessionId,
        conversationCommand: successor
          ? { command: 'clear', phase: 'committed', replacementSessionId: successor }
          : null
      } as unknown as AgentSessionConversationView
    },
    lineageRevision: () => revision
  }
  const set = (sessionId: string, successor: string | null) => {
    next.set(sessionId, successor)
    revision = {}
  }
  const remove = (sessionId: string) => {
    next.delete(sessionId)
    revision = {}
  }
  return { store, set, remove, reads: () => reads, resetReads: () => (reads = 0) }
}

it('walks a long /clear chain once, and only past its end after lineage changes', () => {
  const lineage = lineageStore()
  for (let i = 0; i < 100; i += 1) {
    lineage.set(`s${i}`, `s${i + 1}`)
  }
  lineage.set('s100', null)
  const resolve = createThreadStatusSessionResolver()
  expect(resolve(lineage.store, 's0')).toBe('s100')
  lineage.resetReads()
  expect(resolve(lineage.store, 's0')).toBe('s100')
  expect(lineage.reads()).toBe(0)

  // Another chat is cleared: the chain is not walked again.
  lineage.set('other', null)
  expect(resolve(lineage.store, 's0')).toBe('s100')
  expect(lineage.reads()).toBe(2)

  // This chat is cleared again: only the new step is walked.
  lineage.resetReads()
  lineage.set('s100', 's101')
  lineage.set('s101', null)
  expect(resolve(lineage.store, 's0')).toBe('s101')
  expect(lineage.reads()).toBe(3)
})

it('answers as a fresh walk once the chain is gone or broken', () => {
  const lineage = lineageStore()
  lineage.set('a', 'b')
  lineage.set('b', null)
  const resolve = createThreadStatusSessionResolver()
  expect(resolve(lineage.store, 'a')).toBe('b')
  // The end leaves first; the chat itself is then all that can be named.
  lineage.remove('b')
  expect(resolve(lineage.store, 'a')).toBe('a')
  lineage.remove('a')
  expect(resolve(lineage.store, 'a')).toBe('a')
  // A chain that loops proves nothing.
  lineage.set('x', 'y')
  lineage.set('y', 'x')
  expect(resolve(lineage.store, 'x')).toBe('x')
})
