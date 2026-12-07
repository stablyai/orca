import { describe, expect, it } from 'vitest'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  setAgentSessionRecordUserName,
  type AgentSessionUserNameExpectation
} from '../../runtime/agent-session/records/agent-session-record-conversation-name'
import {
  AcpSessionTitleTracker,
  acpPromptRequestedRenameTitle,
  type AcpRequestedRename,
  type PersistedAcpProviderTitle
} from './acp-session-title'

type TitleEvent = { title: string; explicitRename: boolean }
type PushOpts = { live?: boolean; resumed?: boolean; requestedRename?: AcpRequestedRename | null }

const flush = () => Promise.resolve().then(() => undefined)
const step = async (queue: (() => void)[]) => {
  queue.shift()?.()
  await flush()
}
const rename = (requestId: string, title: string, extra?: Omit<PushOpts, 'requestedRename'>) => ({
  ...extra,
  requestedRename: { requestId, title }
})

function harness(
  initialStored: PersistedAcpProviderTitle | null = null,
  onTitleWrite?: (
    title: string,
    explicitRename: boolean,
    expectation?: AgentSessionUserNameExpectation
  ) => Promise<boolean | void> | boolean | void,
  readNameExpectation?: () => AgentSessionUserNameExpectation | undefined,
  onPersistWrite?: (psid: string, title: string) => Promise<void> | void
) {
  let stored = initialStored
  let writes = 0
  const events: TitleEvent[] = []
  const tracker = new AcpSessionTitleTracker()
  const push = (
    providerSessionId: string,
    update: Parameters<AcpSessionTitleTracker['observeUpdate']>[0]['update'],
    opts: PushOpts = {}
  ) =>
    tracker.observeUpdate({
      sessionId: 'chat-1',
      providerSessionId,
      update,
      live: opts.live ?? true,
      resumed: opts.resumed ?? false,
      requestedRename: opts.requestedRename ?? null,
      providerTitle: {
        read: (_id, psid) => (stored?.providerSessionId === psid ? stored.title : undefined),
        readNameExpectation,
        write: (_id, psid, title) => {
          writes += 1
          const save = () => void (stored = { providerSessionId: psid, title })
          return onPersistWrite ? Promise.resolve(onPersistWrite(psid, title)).then(save) : save()
        }
      },
      onTitleChanged: (_id, title, options) => {
        const explicitRename = options?.explicitRename === true
        events.push({ title, explicitRename })
        return onTitleWrite?.(title, explicitRename, options?.expectation)
      }
    })
  const title = (providerSessionId: string, value: string | null, opts?: PushOpts) =>
    push(providerSessionId, { sessionUpdate: 'session_info_update', title: value }, opts)
  return { push, title, events, stored: () => stored, writes: () => writes }
}

describe('acp-session-title invariants', () => {
  it('dedupes baseline snapshots and never fires explicit rename on unchanged stale titles', () => {
    const h = harness()
    h.title('p1', 'Loaded Title', { live: false })
    h.title('p1', 'Loaded Title')
    h.push('p1', { sessionUpdate: 'session_info_update', _meta: { k: 1 } })
    h.title('p1', '   ')
    h.title('p1', null)
    expect(h.events).toEqual([])

    h.title('p1', '  First\nAuto  ')
    expect(h.events).toEqual([{ title: 'First Auto', explicitRename: false }])

    // Rejected /rename or unadvertised /name echoing the stale baseline must never overwrite a user name.
    h.title('p1', 'First Auto', rename('r1', 'Requested Title'))
    const unadvertised = acpPromptRequestedRenameTitle(
      [{ type: 'text', text: '/name Requested Title' }],
      [{ name: 'rename' }]
    )
    h.title('p1', 'First Auto', {
      requestedRename: unadvertised ? { requestId: 'r2', title: unadvertised } : null
    })
    expect(h.events).toEqual([{ title: 'First Auto', explicitRename: false }])
  })

  it('consumes explicit-rename acknowledgment once per request and keeps unrelated titles on the provider path', () => {
    const req = (text: string, cmds?: { name: string }[]) =>
      acpPromptRequestedRenameTitle([{ type: 'text', text }], cmds)
    expect(req('/rename  My\nTitle  ')).toBe('My Title')
    expect(req('rename this file')).toBeNull()
    expect(req('/rename   ')).toBeNull()
    expect(req('/name My Title')).toBeNull()
    expect(req('/name My Title', [{ name: 'name' }])).toBe('My Title')

    const h = harness()
    h.title('p1', 'Baseline', { live: false })
    h.title('p1', 'Async Auto Title', rename('req-1', 'Explicit Title'))
    h.title('p1', 'Explicit Title', rename('req-1', 'Explicit Title'))
    h.title('p1', 'Explicit Title', rename('req-1', 'Explicit Title'))
    h.title('p1', 'Explicit Title', rename('req-2', 'Explicit Title'))
    h.title('p1', 'Explicit Title', rename('req-2', 'Explicit Title'))
    expect(h.events).toEqual([
      { title: 'Async Auto Title', explicitRename: false },
      { title: 'Explicit Title', explicitRename: true },
      { title: 'Explicit Title', explicitRename: true }
    ])
  })

  it('retains recovery on rejected writes while protecting later user renames via captured expectation', async () => {
    let shouldFail = true
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: setAgentSessionRecordUserName reads/writes only sessionId, conversationName, conversationNameSource, updatedAt.
    let record = {
      sessionId: 'chat-1',
      conversationName: 'Initial Auto',
      updatedAt: 100
    } as AgentSessionRecord
    const readExp = (): AgentSessionUserNameExpectation => ({
      expectedName: record.conversationName ?? null,
      expectedNameSource: record.conversationNameSource === 'user' ? 'user' : null
    })
    const applyRename = (title: string, exp?: AgentSessionUserNameExpectation) => {
      const res = setAgentSessionRecordUserName(record, title, 'rename', 200, exp)
      record = res.record
      return res.changed
    }
    const h = harness(
      { providerSessionId: 'p1', title: 'Saved Title' },
      async (title, explicitRename, expectation) => {
        if (shouldFail) {
          throw new Error('store busy')
        }
        return explicitRename ? applyRename(title, expectation) : true
      },
      readExp
    )

    h.title('p1', 'Transient Title', { resumed: true })
    await flush()
    expect(h.stored()).toEqual({ providerSessionId: 'p1', title: 'Saved Title' })
    expect(h.writes()).toBe(0)
    const afterRestart = harness(h.stored())
    afterRestart.title('p1', 'Transient Title', { resumed: true })
    expect(afterRestart.events).toEqual([{ title: 'Transient Title', explicitRename: false }])

    shouldFail = false
    h.title('p1', 'Transient Title', { resumed: true })
    await flush()
    expect(h.stored()).toEqual({ providerSessionId: 'p1', title: 'Transient Title' })

    shouldFail = true
    h.title('p1', 'Retry Ok', rename('req-ok', 'Retry Ok'))
    await flush()
    shouldFail = false
    h.title('p1', 'Retry Ok')
    await flush()
    expect(record.conversationName).toBe('Retry Ok')
    const eventsAfterConsume = h.events.length
    h.title('p1', 'Retry Ok', rename('req-ok', 'Retry Ok'))
    expect(h.events.length).toBe(eventsAfterConsume)

    shouldFail = true
    h.title('p1', 'Rename X', rename('req-fail', 'Rename X'))
    await flush()
    applyRename('User Tab Y')
    shouldFail = false
    h.title('p1', 'Rename X')
    await flush()
    expect(record.conversationName).toBe('User Tab Y')
    h.title('p1', 'Rename X', rename('req-new', 'Rename X'))
    await flush()
    expect(record.conversationName).toBe('Rename X')

    const holds: (() => void)[] = []
    const q = harness(
      null,
      async (t, explicit, exp) => {
        await new Promise<void>((r) => holds.push(r))
        return explicit ? applyRename(t, exp) : true
      },
      readExp
    )
    q.title('p1', 'ACP A', rename('q-a', 'ACP A'))
    q.title('p1', 'ACP B', rename('q-b', 'ACP B'))
    await step(holds)
    await step(holds)
    expect(record.conversationName).toBe('ACP B')

    q.title('p1', 'ACP C', rename('q-c', 'ACP C'))
    q.title('p1', 'ACP D', rename('q-d', 'ACP D'))
    applyRename('Local Y')
    await step(holds)
    await step(holds)
    expect(record.conversationName).toBe('Local Y')

    q.title('p1', 'Same Local', rename('q-e', 'Same Local'))
    q.title('p1', 'ACP F', rename('q-f', 'ACP F'))
    applyRename('Same Local')
    await step(holds)
    await step(holds)
    expect(record.conversationName).toBe('Same Local')
    q.title('p1', 'Same Local', rename('q-e', 'Same Local'))
    expect(q.events.at(-1)).toEqual({ title: 'Same Local', explicitRename: false })
    await step(holds)

    const persistHolds: (() => void)[] = []
    const p = harness(
      { providerSessionId: 'p1', title: 'A' },
      undefined,
      undefined,
      () => new Promise<void>((r) => persistHolds.push(r))
    )
    p.title('p1', 'B')
    p.title('p1', 'A')
    await step(persistHolds)
    await step(persistHolds)
    expect(p.stored()).toEqual({ providerSessionId: 'p1', title: 'A' })
  })

  it('preserves queued explicit renames when automatic titles arrive and when explicit writes fail', async () => {
    const resolvers: (() => void)[] = []
    let failNext = false
    const h = harness(null, () =>
      failNext
        ? ((failNext = false), Promise.reject(new Error('transient')))
        : new Promise<void>((r) => resolvers.push(r))
    )
    h.title('p1', 'Auto A')
    h.title('p1', 'Explicit X', rename('req-1', 'Explicit X'))
    h.title('p1', 'Auto B')
    h.title('p1', 'Auto C')
    expect(h.events).toEqual([{ title: 'Auto A', explicitRename: false }])
    await step(resolvers)
    expect(h.events.at(-1)).toEqual({ title: 'Explicit X', explicitRename: true })
    await step(resolvers)
    expect(h.events.at(-1)).toEqual({ title: 'Auto C', explicitRename: false })
    await step(resolvers)
    expect(h.stored()).toEqual({ providerSessionId: 'p1', title: 'Auto C' })

    failNext = true
    h.title('p1', 'Explicit Z', rename('req-2', 'Explicit Z'))
    h.title('p1', 'Auto D')
    await flush()
    await step(resolvers)
    h.title('p1', 'Explicit Z')
    expect(h.events.slice(-3)).toEqual([
      { title: 'Explicit Z', explicitRename: true },
      { title: 'Auto D', explicitRename: false },
      { title: 'Explicit Z', explicitRename: true }
    ])
  })

  it('scopes baselines by provider session and honors persisted resume baselines', () => {
    const h = harness({ providerSessionId: 'p1', title: 'Saved Title' })
    h.title('p1', 'Saved Title', { resumed: true })
    expect(h.events).toEqual([])
    expect(h.writes()).toBe(0)
    h.title('p1', 'After Restart', { resumed: true })
    expect(h.events).toEqual([{ title: 'After Restart', explicitRename: false }])
    expect(h.stored()).toEqual({ providerSessionId: 'p1', title: 'After Restart' })
    const h2 = harness(h.stored())
    h2.title('p2', 'After Restart')
    expect(h2.events).toEqual([{ title: 'After Restart', explicitRename: false }])
    expect(h2.stored()).toEqual({ providerSessionId: 'p2', title: 'After Restart' })
    const h3 = harness()
    h3.title('p1', 'Stale Title', rename('r3', 'Direct Rename', { resumed: true }))
    expect(h3.events).toEqual([])
    h3.title('p1', 'Direct Rename', rename('r3', 'Direct Rename', { resumed: true }))
    expect(h3.events).toEqual([{ title: 'Direct Rename', explicitRename: true }])
    const h4 = harness()
    h4.title('p1', 'Direct Rename', rename('r4', 'Direct Rename', { resumed: true }))
    expect(h4.events).toEqual([{ title: 'Direct Rename', explicitRename: true }])
  })
})
