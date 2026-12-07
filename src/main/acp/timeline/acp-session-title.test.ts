import { describe, expect, it } from 'vitest'
import {
  AcpSessionTitleTracker,
  acpPromptRequestedRenameTitle,
  observeAcpSessionTitle,
  type AcpRequestedRename,
  type PersistedAcpProviderTitle
} from './acp-session-title'

type TitleEvent = { title: string; explicitRename: boolean }

function harness(
  initialStored: PersistedAcpProviderTitle | null = null,
  onTitleWrite?: (title: string, explicitRename: boolean) => Promise<void> | void
) {
  let stored = initialStored
  let writes = 0
  const events: TitleEvent[] = []
  const tracker = new AcpSessionTitleTracker()
  const push = (
    providerSessionId: string,
    update: Parameters<typeof observeAcpSessionTitle>[0]['update'],
    opts: { live?: boolean; resumed?: boolean; requestedRename?: AcpRequestedRename | null } = {}
  ) => {
    observeAcpSessionTitle({
      tracker,
      sessionId: 'chat-1',
      providerSessionId,
      update,
      live: opts.live ?? true,
      resumed: opts.resumed ?? false,
      requestedRename: opts.requestedRename ?? null,
      providerTitle: {
        read: (_id, psid) => (stored?.providerSessionId === psid ? stored.title : undefined),
        write: (_id, psid, title) => {
          writes += 1
          stored = { providerSessionId: psid, title }
        }
      },
      onTitleChanged: (_id, title, options) => {
        const explicitRename = options?.explicitRename === true
        events.push({ title, explicitRename })
        return onTitleWrite?.(title, explicitRename)
      }
    })
  }
  return { push, events, stored: () => stored, writes: () => writes }
}

describe('acp-session-title invariants', () => {
  it('dedupes baseline snapshots and never fires explicit rename on unchanged stale titles', () => {
    const h = harness()
    h.push('p1', { sessionUpdate: 'session_info_update', title: 'Loaded Title' }, { live: false })
    h.push('p1', { sessionUpdate: 'session_info_update', title: 'Loaded Title' })
    h.push('p1', { sessionUpdate: 'session_info_update', _meta: { k: 1 } })
    h.push('p1', { sessionUpdate: 'session_info_update', title: '   ' })
    h.push('p1', { sessionUpdate: 'session_info_update', title: null })
    expect(h.events).toEqual([])

    h.push('p1', { sessionUpdate: 'session_info_update', title: '  First\nAuto  ' })
    expect(h.events).toEqual([{ title: 'First Auto', explicitRename: false }])

    // Rejected /rename or unadvertised /name echoing the stale baseline must never overwrite a user name.
    h.push(
      'p1',
      { sessionUpdate: 'session_info_update', title: 'First Auto' },
      { requestedRename: { requestId: 'r1', title: 'Requested Title' } }
    )
    const unadvertised = acpPromptRequestedRenameTitle(
      [{ type: 'text', text: '/name Requested Title' }],
      [{ name: 'rename' }]
    )
    h.push(
      'p1',
      { sessionUpdate: 'session_info_update', title: 'First Auto' },
      { requestedRename: unadvertised ? { requestId: 'r2', title: unadvertised } : null }
    )
    expect(h.events).toEqual([{ title: 'First Auto', explicitRename: false }])
  })

  it('consumes explicit-rename acknowledgment once per request and keeps unrelated titles on the provider path', () => {
    expect(acpPromptRequestedRenameTitle([{ type: 'text', text: '/rename  My\nTitle  ' }])).toBe(
      'My Title'
    )
    expect(acpPromptRequestedRenameTitle([{ type: 'text', text: 'rename this file' }])).toBeNull()
    expect(acpPromptRequestedRenameTitle([{ type: 'text', text: '/rename   ' }])).toBeNull()
    expect(acpPromptRequestedRenameTitle([{ type: 'text', text: '/name My Title' }])).toBeNull()
    expect(
      acpPromptRequestedRenameTitle([{ type: 'text', text: '/name My Title' }], [{ name: 'name' }])
    ).toBe('My Title')

    const h = harness()
    h.push('p1', { sessionUpdate: 'session_info_update', title: 'Baseline' }, { live: false })

    // Unrelated changed title during /rename goes through the provider path and leaves the rename unconsumed.
    h.push(
      'p1',
      { sessionUpdate: 'session_info_update', title: 'Async Auto Title' },
      { requestedRename: { requestId: 'req-1', title: 'Explicit Title' } }
    )
    // Matching title consumes req-1 once; repeated snapshots during the same request are suppressed.
    h.push(
      'p1',
      { sessionUpdate: 'session_info_update', title: 'Explicit Title' },
      { requestedRename: { requestId: 'req-1', title: 'Explicit Title' } }
    )
    h.push(
      'p1',
      { sessionUpdate: 'session_info_update', title: 'Explicit Title' },
      { requestedRename: { requestId: 'req-1', title: 'Explicit Title' } }
    )
    // A separate later /rename to the same title is honored once, then suppressed again.
    h.push(
      'p1',
      { sessionUpdate: 'session_info_update', title: 'Explicit Title' },
      { requestedRename: { requestId: 'req-2', title: 'Explicit Title' } }
    )
    h.push(
      'p1',
      { sessionUpdate: 'session_info_update', title: 'Explicit Title' },
      { requestedRename: { requestId: 'req-2', title: 'Explicit Title' } }
    )
    expect(h.events).toEqual([
      { title: 'Async Auto Title', explicitRename: false },
      { title: 'Explicit Title', explicitRename: true },
      { title: 'Explicit Title', explicitRename: true }
    ])
  })

  it('retains recovery on rejected name writes without advancing confirmed or persisted baselines', async () => {
    let shouldFail = true
    const h = harness({ providerSessionId: 'p1', title: 'Saved Title' }, async () => {
      if (shouldFail) {
        throw new Error('store busy')
      }
    })

    h.push(
      'p1',
      { sessionUpdate: 'session_info_update', title: 'Transient Title' },
      { resumed: true }
    )
    await Promise.resolve()
    await Promise.resolve()
    expect(h.events).toEqual([{ title: 'Transient Title', explicitRename: false }])
    expect(h.stored()).toEqual({ providerSessionId: 'p1', title: 'Saved Title' })
    expect(h.writes()).toBe(0)

    // Restarting after the failed write sees the old persisted baseline and retries.
    const afterRestart = harness(h.stored())
    afterRestart.push(
      'p1',
      { sessionUpdate: 'session_info_update', title: 'Transient Title' },
      { resumed: true }
    )
    expect(afterRestart.events).toEqual([{ title: 'Transient Title', explicitRename: false }])

    // Same-process retry on an identical snapshot succeeds once the write stops failing.
    shouldFail = false
    h.push(
      'p1',
      { sessionUpdate: 'session_info_update', title: 'Transient Title' },
      { resumed: true }
    )
    await Promise.resolve()
    await Promise.resolve()
    expect(h.events).toEqual([
      { title: 'Transient Title', explicitRename: false },
      { title: 'Transient Title', explicitRename: false }
    ])
    expect(h.stored()).toEqual({ providerSessionId: 'p1', title: 'Transient Title' })

    // Rejected explicit rename retains explicitRename: true even after the /rename turn ends.
    shouldFail = true
    h.push(
      'p1',
      { sessionUpdate: 'session_info_update', title: 'Transient Title' },
      { requestedRename: { requestId: 'req-fail', title: 'Transient Title' } }
    )
    await Promise.resolve()
    await Promise.resolve()
    shouldFail = false
    h.push('p1', { sessionUpdate: 'session_info_update', title: 'Transient Title' })
    await Promise.resolve()
    await Promise.resolve()
    // Once the retry succeeds, the rename request is consumed and duplicate snapshots stay silent.
    h.push(
      'p1',
      { sessionUpdate: 'session_info_update', title: 'Transient Title' },
      { requestedRename: { requestId: 'req-fail', title: 'Transient Title' } }
    )
    expect(h.events).toEqual([
      { title: 'Transient Title', explicitRename: false },
      { title: 'Transient Title', explicitRename: false },
      { title: 'Transient Title', explicitRename: true },
      { title: 'Transient Title', explicitRename: true }
    ])
  })

  it('scopes baselines by provider session and honors persisted resume baselines', () => {
    const h = harness({ providerSessionId: 'p1', title: 'Saved Title' })
    h.push('p1', { sessionUpdate: 'session_info_update', title: 'Saved Title' }, { resumed: true })
    expect(h.events).toEqual([])
    expect(h.writes()).toBe(0)

    h.push(
      'p1',
      { sessionUpdate: 'session_info_update', title: 'After Restart' },
      { resumed: true }
    )
    expect(h.events).toEqual([{ title: 'After Restart', explicitRename: false }])
    expect(h.stored()).toEqual({ providerSessionId: 'p1', title: 'After Restart' })

    // p1's persisted baseline does not suppress the same title on p2.
    const h2 = harness(h.stored())
    h2.push('p2', { sessionUpdate: 'session_info_update', title: 'After Restart' })
    expect(h2.events).toEqual([{ title: 'After Restart', explicitRename: false }])
    expect(h2.stored()).toEqual({ providerSessionId: 'p2', title: 'After Restart' })

    // Pre-upgrade title-less resume silently seeds non-matching snapshots, but honors a matching /rename.
    const h3 = harness()
    h3.push(
      'p1',
      { sessionUpdate: 'session_info_update', title: 'Stale Title' },
      { resumed: true, requestedRename: { requestId: 'r3', title: 'Direct Rename' } }
    )
    expect(h3.events).toEqual([])
    h3.push(
      'p1',
      { sessionUpdate: 'session_info_update', title: 'Direct Rename' },
      { resumed: true, requestedRename: { requestId: 'r3', title: 'Direct Rename' } }
    )
    expect(h3.events).toEqual([{ title: 'Direct Rename', explicitRename: true }])

    const h4 = harness()
    h4.push(
      'p1',
      { sessionUpdate: 'session_info_update', title: 'Direct Rename' },
      { resumed: true, requestedRename: { requestId: 'r4', title: 'Direct Rename' } }
    )
    expect(h4.events).toEqual([{ title: 'Direct Rename', explicitRename: true }])
  })
})
