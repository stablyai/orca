import { describe, expect, it } from 'vitest'
import { chatPaneKey } from '../../../../../shared/agent-session/view/chat-pane-address'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { withOpenedEntry } from './activity-inbox-opened'

function thread(overrides: Partial<AgentPaneThread>): AgentPaneThread {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the helper reads paneKey, latestTimestamp and the status fields only.
  return { paneKey: 'a', unread: false, latestTimestamp: 1, ...overrides } as AgentPaneThread
}

function agent(source: AgentPaneThread): ActivityInboxEntry {
  return {
    kind: 'agent',
    key: `agent:${source.paneKey}`,
    at: 1,
    thread: source,
    ask: true,
    read: !source.unread,
    bot: null
  }
}

describe('withOpenedEntry', () => {
  it('leaves the list alone when nothing is opened or the opened row is still listed', () => {
    const listed = [agent(thread({}))]
    expect(withOpenedEntry(listed, null, [])).toBe(listed)
    expect(withOpenedEntry(listed, listed[0], [])).toBe(listed)
  })

  it('keeps an opened agent row after it leaves the inbox, with its pane as it is now', () => {
    const opened = agent(thread({ currentAgentState: 'waiting' }))
    const working = thread({ currentAgentState: 'working', latestTimestamp: 5 })
    const [kept] = withOpenedEntry([], opened, [working])
    expect(kept).toMatchObject({ key: 'agent:a', at: 5, ask: false })
    expect(kept.kind === 'agent' && kept.thread).toBe(working)
  })

  it('does not restore the pre-read chat snapshot when the last view closes', () => {
    const paneKey = chatPaneKey('chat')
    const opened = agent(thread({ paneKey, unread: true }))
    const read = thread({ paneKey, unread: false })
    expect(withOpenedEntry([agent(read)], opened, [read])).toEqual([agent(read)])
    expect(withOpenedEntry([], opened, [])).toEqual([])

    const unread = thread({ paneKey, unread: true, latestTimestamp: 2 })
    expect(withOpenedEntry([agent(unread)], opened, [unread])).toEqual([agent(unread)])
  })

  it('keeps an opened row as it was, marked gone, once its pane or item is gone', () => {
    const opened = agent(thread({}))
    expect(withOpenedEntry([], opened, [])).toEqual([{ ...opened, gone: true }])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only key and kind are read.
    const item = { kind: 'item', key: 'item:x', at: 2 } as ActivityInboxEntry
    expect(withOpenedEntry([], item, [])).toEqual([{ ...item, gone: true }])
  })

  it('keeps an opened live-only row live-only while its chat still has no events', () => {
    const base = agent(thread({ events: [] }))
    const opened = base.kind === 'agent' ? { ...base, liveOnly: true as const } : base
    const [kept] = withOpenedEntry([], opened, [thread({ events: [] })])
    expect(kept).toMatchObject({ key: 'agent:a', liveOnly: true })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the event count is read.
    const withEvent = thread({ events: [{}] as AgentPaneThread['events'] })
    const [read] = withOpenedEntry([], opened, [withEvent])
    expect(read).not.toHaveProperty('liveOnly')
  })

  it('keeps an opened running row a progress row while its chat still runs', () => {
    const base = agent(thread({ currentAgentState: 'working', unread: true }))
    const opened = base.kind === 'agent' ? { ...base, running: true as const } : base
    const [kept] = withOpenedEntry([], opened, [
      thread({ currentAgentState: 'working', unread: true })
    ])
    expect(kept).toMatchObject({ key: 'agent:a', running: true, read: true })
    const [done] = withOpenedEntry([], opened, [thread({ currentAgentState: null, unread: true })])
    expect(done).not.toHaveProperty('running')
  })
})
