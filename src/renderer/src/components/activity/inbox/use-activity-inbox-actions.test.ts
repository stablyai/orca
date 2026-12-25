// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { filterActivityInboxEntries } from './activity-inbox-filters'
import { createActivityInboxSelection } from './activity-inbox-selection'
import { useActivityInboxActions } from './use-activity-inbox-actions'

function agentEntry(key: string): Extract<ActivityInboxEntry, { kind: 'agent' }> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the actions only pass the thread through.
  const thread = { paneKey: key } as unknown as AgentPaneThread
  return { kind: 'agent', key, at: 1_000, thread, ask: false, read: false, bot: null }
}

// Mirrors ActivityInbox with Unreads on: the kept set it builds, and the rows it lists once they read.
function renderInbox(shownEntries: ActivityInboxEntry[]) {
  const kept = new Set<string>()
  const markThreadsRead = vi.fn()
  const markAllThreadsRead = vi.fn()
  const { result } = renderHook(() =>
    useActivityInboxActions({
      shownEntries,
      itemsByBot: new Map(),
      unreadItemRows: [],
      threadActions: { markThreadsRead, markThreadsUnread: vi.fn(), markAllThreadsRead },
      selection: createActivityInboxSelection(),
      unreadsOnly: true,
      keptWhileUnreadsOnly: kept,
      keepListed: (keys) => keys.forEach((key) => kept.add(key)),
      openedKey: null,
      setOpened: vi.fn(),
      setPopoverItem: vi.fn()
    })
  )
  const listedOnceRead = (): string[] =>
    filterActivityInboxEntries(
      shownEntries.map((entry) => ({ ...entry, read: true })),
      { unreadsOnly: true, keptWhileUnreadsOnly: kept, statusFilter: 'all', searchQuery: '' }
    ).map((entry) => entry.key)
  return { actions: result.current, markThreadsRead, markAllThreadsRead, listedOnceRead }
}

describe('useActivityInboxActions under Unreads', () => {
  it('drops a row marked read from its hover button', () => {
    const entry = agentEntry('agent:a')
    const inbox = renderInbox([entry])
    inbox.actions.rowHandlers.toggleRead(entry)
    expect(inbox.markThreadsRead).toHaveBeenCalledWith([entry.thread])
    expect(inbox.listedOnceRead()).toEqual([])
  })

  it('drops rows marked read in bulk or with Mark all read', () => {
    const entries = [agentEntry('agent:a'), agentEntry('agent:b')]
    const bulk = renderInbox(entries)
    bulk.actions.pickAll()
    bulk.actions.bulk('read')
    expect(bulk.markThreadsRead).toHaveBeenCalledWith(entries.map((entry) => entry.thread))
    expect(bulk.listedOnceRead()).toEqual([])

    const all = renderInbox(entries)
    all.actions.markAllRead()
    expect(all.markAllThreadsRead).toHaveBeenCalledOnce()
    expect(all.listedOnceRead()).toEqual([])
  })

  it('reports that U read the row away, so keyboard focus moves on', () => {
    const inbox = renderInbox([agentEntry('agent:a')])
    expect(inbox.actions.toggleReadByKey('agent:a')).toBe(true)
    expect(inbox.markThreadsRead).toHaveBeenCalledOnce()
    expect(inbox.listedOnceRead()).toEqual([])
  })

  it('drops an opened agent and lets a later result on the same pane leave on U', () => {
    const entry = agentEntry('agent:a')
    const inbox = renderInbox([entry])
    expect(inbox.actions.openEntry(entry)).toBe(true)
    expect(inbox.listedOnceRead()).toEqual([])
    expect(inbox.actions.toggleReadByKey('agent:a')).toBe(true)
  })
})
