import { describe, expect, it } from 'vitest'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  setAgentSessionRecordUserName,
  type AgentSessionUserNameExpectation
} from '../../runtime/agent-session/records/agent-session-record-conversation-name'
import {
  AcpSessionTitleTracker,
  type AcpRequestedRename,
  type PersistedAcpProviderTitle
} from './acp-session-title'

type TitleEvent = { title: string; explicitRename: boolean }
type PushOpts = { live?: boolean; resumed?: boolean; requestedRename?: AcpRequestedRename | null }

const flush = () => Promise.resolve().then(() => undefined)
const step = async (queue: (() => void)[], count = 1) => {
  for (let i = 0; i < count; i += 1) {
    queue.shift()?.()
    await flush()
  }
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
      async (title, explicit, exp) => {
        if (shouldFail) {
          throw new Error('store busy')
        }
        return explicit ? applyRename(title, exp) : true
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
    await step(holds, 2)
    expect(record.conversationName).toBe('ACP B')
    q.title('p1', 'ACP C', rename('q-c', 'ACP C'))
    q.title('p1', 'ACP D', rename('q-d', 'ACP D'))
    applyRename('Local Y')
    await step(holds, 2)
    expect(record.conversationName).toBe('Local Y')
    q.title('p1', 'Same Local', rename('q-e', 'Same Local'))
    q.title('p1', 'ACP F', rename('q-f', 'ACP F'))
    applyRename('Same Local')
    await step(holds, 2)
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
    await step(persistHolds, 2)
    expect(p.stored()).toEqual({ providerSessionId: 'p1', title: 'A' })
  })
})
