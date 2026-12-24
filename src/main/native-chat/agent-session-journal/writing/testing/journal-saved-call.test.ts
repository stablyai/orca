import { describe, expect, it } from 'vitest'
import type { AgentJournalToolCallItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { resolveJournalGuardedItem } from '../journal-timeline-resolution'

const identity = {
  provider: 'legacy',
  agent: 'opencode',
  sessionId: 's',
  recordId: 'tool:c1'
} as const
const saved: AgentJournalToolCallItem = {
  kind: 'tool-call',
  callId: 'c1',
  name: 'task',
  input: { prompt: 'review the diff' },
  state: 'running'
}
const viewOf = (body: AgentJournalToolCallItem) => ({
  item: () => ({ itemId: 'i', revision: 1, body, sequence: 1, observedAt: 0 }),
  itemBody: () => null
})
const view = viewOf(saved)

describe('a call update whose start a cut replay lost', () => {
  it('settles the saved row and keeps its name and input', () => {
    const bare: AgentJournalToolCallItem = {
      kind: 'tool-call',
      callId: 'c1',
      name: 'tool',
      input: null,
      state: 'completed'
    }
    const resolution = { kind: 'guarded-item', identity, body: bare, change: 'close' } as const
    const thread = { kind: 'thread' } as const
    expect(
      resolveJournalGuardedItem(view, { ...resolution, keepsSavedCall: true }, thread)
    ).toEqual({ kind: 'resolved', item: { identity, body: { ...saved, state: 'completed' } } })
    // An input the update gives stands.
    const given = { ...bare, input: { prompt: 'review the whole diff' } }
    expect(
      resolveJournalGuardedItem(view, { ...resolution, body: given, keepsSavedCall: true }, thread)
    ).toEqual({ kind: 'resolved', item: { identity, body: { ...given, name: 'task' } } })
    // Without the mark the update's own fields stand, as for any provider.
    expect(resolveJournalGuardedItem(view, resolution, thread)).toEqual({
      kind: 'resolved',
      item: { identity, body: bare }
    })
  })

  it('keeps the copy of the image a saved read returned, filed as a read', () => {
    const read = { ...saved, name: 'read', input: { filePath: '/agent/a.png' } }
    const update: AgentJournalToolCallItem = {
      kind: 'tool-call',
      callId: 'c1',
      name: 'tool',
      input: null,
      state: 'completed'
    }
    const resolve = (held: AgentJournalToolCallItem, body: AgentJournalToolCallItem) =>
      resolveJournalGuardedItem(
        viewOf(held),
        { kind: 'guarded-item', identity, body, change: 'close', keepsSavedCall: true },
        { kind: 'thread' }
      )
    const kept = {
      kind: 'resolved',
      item: { identity, body: { ...read, state: 'completed', readImagePaths: ['/store/a'] } }
    }
    expect(resolve({ ...read, readImagePaths: ['/store/a'] }, update)).toEqual(kept)
    // The update alone does not name the file, so its images arrive as a plain tool's.
    expect(resolve(read, { ...update, outputImagePaths: ['/store/a'] })).toEqual(kept)
  })
})
