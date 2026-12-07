import { describe, expect, it } from 'vitest'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { applyAgentSessionRecordCommand } from '../../runtime/agent-session/records/agent-session-record-command'
import {
  AcpSessionTitleTracker,
  acpPromptRenamesSession,
  observeAcpSessionTitle,
  type PersistedAcpProviderTitle
} from './acp-session-title'

const SESSION = 'chat-1'

describe('observeAcpSessionTitle invariants', () => {
  it('enforces baseline vs change, user-name protection, provider-session scoping, and persisted resume baselines', () => {
    let record = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: SESSION }))
    const events: { title: string; explicitRename: boolean }[] = []
    let persistedWrites = 0

    const providerTitle = {
      read: (_sessionId: string, providerSessionId: string) =>
        record.providerConversationTitle?.providerSessionId === providerSessionId
          ? record.providerConversationTitle.title
          : undefined,
      write: (_sessionId: string, providerSessionId: string, title: string) => {
        persistedWrites += 1
        record = applyAgentSessionRecordCommand(record, {
          kind: 'provider-title',
          title: { providerSessionId, title },
          now: 1
        }).record
      }
    }

    const onTitleChanged = (
      _sessionId: string,
      title: string,
      options?: { explicitRename?: boolean }
    ) => {
      const explicitRename = options?.explicitRename === true
      events.push({ title, explicitRename })
      record = applyAgentSessionRecordCommand(
        record,
        explicitRename
          ? { kind: 'user-name', name: title, write: 'rename', now: 2 }
          : { kind: 'name-if-current', name: title, contextId: null, now: 2 }
      ).record
    }

    let tracker = new AcpSessionTitleTracker()
    let persisted: PersistedAcpProviderTitle | null = null
    const push = (
      providerSessionId: string,
      update: Parameters<typeof observeAcpSessionTitle>[0]['update'],
      opts: { live?: boolean; resumed?: boolean; renamesSession?: boolean } = {}
    ) => {
      persisted = observeAcpSessionTitle({
        tracker,
        sessionId: SESSION,
        providerSessionId,
        update,
        live: opts.live ?? true,
        resumed: opts.resumed ?? false,
        renamesSession: opts.renamesSession ?? false,
        providerTitle,
        onTitleChanged,
        persisted
      })
    }

    // 1. Baseline vs change: non-live snapshot seeds baseline without emitting; repeats & invalid updates are ignored.
    push('p1', { sessionUpdate: 'session_info_update', title: 'Loaded Title' }, { live: false })
    push('p1', { sessionUpdate: 'session_info_update', title: 'Loaded Title' })
    push('p1', { sessionUpdate: 'session_info_update', _meta: { k: 1 } })
    push('p1', { sessionUpdate: 'session_info_update', title: '   ' })
    push('p1', { sessionUpdate: 'session_info_update', title: null })
    expect(events).toEqual([])
    expect(record.conversationName).toBeUndefined()

    // Live automatic change normalizes and writes without stamping conversationNameSource: 'user'.
    push('p1', { sessionUpdate: 'session_info_update', title: '  First\nAuto  ' })
    expect(events).toEqual([{ title: 'First Auto', explicitRename: false }])
    expect(record.conversationName).toBe('First Auto')
    expect(record.conversationNameSource).toBeUndefined()

    // 2. User-name protection: even 2nd+ distinct automatic titles never overwrite a user-chosen name.
    record = applyAgentSessionRecordCommand(record, {
      kind: 'user-name',
      name: 'My Manual Tab',
      write: 'rename',
      now: 3
    }).record
    push('p1', { sessionUpdate: 'session_info_update', title: 'Second Auto' })
    push('p1', { sessionUpdate: 'session_info_update', title: 'Third Auto' })
    expect(record.conversationName).toBe('My Manual Tab')
    expect(record.conversationNameSource).toBe('user')
    expect(events.slice(1)).toEqual([
      { title: 'Second Auto', explicitRename: false },
      { title: 'Third Auto', explicitRename: false }
    ])

    // Explicit /rename command DOES update the user name (even back to the current provider baseline).
    expect(acpPromptRenamesSession([{ type: 'text', text: '/rename Explicit Title' }])).toBe(true)
    expect(acpPromptRenamesSession([{ type: 'text', text: 'rename this file' }])).toBe(false)
    push(
      'p1',
      { sessionUpdate: 'session_info_update', title: 'Third Auto' },
      { renamesSession: true }
    )
    expect(record.conversationName).toBe('Third Auto')
    expect(record.conversationNameSource).toBe('user')
    expect(events.at(-1)).toEqual({ title: 'Third Auto', explicitRename: true })

    // 3. Persisted baseline on title-less resume: cold restart ignores unchanged snapshot without rewriting.
    tracker = new AcpSessionTitleTracker()
    persisted = null
    const writesBeforeResume = persistedWrites
    const eventsBeforeResume = events.length
    push('p1', { sessionUpdate: 'session_info_update', title: 'Third Auto' }, { resumed: true })
    expect(events.length).toBe(eventsBeforeResume)
    expect(persistedWrites).toBe(writesBeforeResume)

    // Subsequent distinct title after restart fires and updates persisted baseline.
    push('p1', { sessionUpdate: 'session_info_update', title: 'After Restart' }, { resumed: true })
    expect(events.at(-1)).toEqual({ title: 'After Restart', explicitRename: false })
    expect(record.providerConversationTitle).toEqual({
      providerSessionId: 'p1',
      title: 'After Restart'
    })

    // 4. Provider-session scoping: p1's persisted baseline does not suppress the same title on p2.
    tracker = new AcpSessionTitleTracker()
    persisted = null
    push('p2', { sessionUpdate: 'session_info_update', title: 'After Restart' })
    expect(events.at(-1)).toEqual({ title: 'After Restart', explicitRename: false })
    expect(record.providerConversationTitle).toEqual({
      providerSessionId: 'p2',
      title: 'After Restart'
    })

    // Pre-upgrade title-less resume (no persisted baseline) seeds non-rename snapshot silently, but honors explicit /rename.
    record = applyAgentSessionRecordCommand(record, {
      kind: 'provider-title',
      title: null,
      now: 4
    }).record
    tracker = new AcpSessionTitleTracker()
    persisted = null
    const eventsBeforeSeed = events.length
    push('p1', { sessionUpdate: 'session_info_update', title: 'Stale Title' }, { resumed: true })
    expect(events.length).toBe(eventsBeforeSeed)
    expect(record.providerConversationTitle).toEqual({
      providerSessionId: 'p1',
      title: 'Stale Title'
    })

    record = applyAgentSessionRecordCommand(record, {
      kind: 'provider-title',
      title: null,
      now: 5
    }).record
    tracker = new AcpSessionTitleTracker()
    persisted = null
    push(
      'p1',
      { sessionUpdate: 'session_info_update', title: 'Direct Rename' },
      { resumed: true, renamesSession: true }
    )
    expect(events.at(-1)).toEqual({ title: 'Direct Rename', explicitRename: true })
    expect(record.conversationName).toBe('Direct Rename')
  })
})
