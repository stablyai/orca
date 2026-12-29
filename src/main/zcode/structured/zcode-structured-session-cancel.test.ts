import { expect, it } from 'vitest'
import { providerTimelineRequestRows as rw } from '../../native-chat/agent-session-timeline/provider-timeline-writer-resolution'
import type { StructuredAgentSessionEventSink as Sink } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { ZcodeAppServerHandlers as Handlers } from '../app-server/zcode-app-server-connection-types'
import { ZcodeStructuredSessionAdapter } from './session-lifecycle/zcode-structured-session-adapter'

const S = { sessionId: 's', fence: 1 }
const no = async () => {}
const DENY = { decision: 'deny', reason: 'Cancelled by user' }
const STOPS = ['session/stop', 'v4/command']
const L1 = { command: 'zcode', args: [], runtimeKind: 'standalone-cli' as const, cwd: '/tmp' }
const L2 = { env: {}, envToDelete: [], resumeSessionId: null, forkedFromSessionId: null }
const resolveLaunch = async () => ({ ...L1, ...L2, readOnly: null, mcpServers: [] })
const C1 = { pid: 1, closed: false, spawned: Promise.resolve(), stderrTail: () => '', notify: no }
const C2 = { respondWithError: no, close: async () => true, forceClose: async () => true }
const D1 = { onLifecycle: no, onChildWorkEvidence: no, onDispatchSettledLate: no }
const D2 = { resolveEnvironment: async () => ({}), readProcessStartTime: async () => 1 }
const D = { ...D1, ...D2, resolveLaunch, resolveWorkspacePath: async () => '/tmp' }
const ID = { ...S, agent: 'zcode', workspaceId: 'w', hostId: 'local', providerHandle: null }
const PERM = { requestId: 'r1', toolName: 'Bash', input: { command: 'ls' } }

async function openZcode() {
  let h: Handlers = {}
  const hold = Promise.withResolvers<void>()
  const reqs: string[] = []
  const rs: unknown[][] = []
  const ps: Parameters<ZcodeStructuredSessionAdapter['routePromptCancel']>[0][] = []
  const request = async (m: string) => {
    reqs.push(m)
    await (m === 'session/close' ? hold.promise : undefined)
    return JSON.parse(m === 'session/create' ? '{"session":{"sessionId":"z1"}}' : '{}')
  }
  const c = { ...C1, ...C2, request, respond: (...a: unknown[]) => rs.push(a) }
  const a = new ZcodeStructuredSessionAdapter({ ...D, openConnection: (_, n = {}) => ((h = n), c) })
  const tryAppendTransition: NonNullable<Sink['tryAppendTransition']> = (tx) => {
    for (const s of tx.steps) {
      const r = s.kind === 'item' && s.resolution.kind === 'request-open' ? s.resolution : null
      if (r && (r.body.kind === 'approval' || r.body.kind === 'question')) {
        ps.push({ sessionId: 's', itemId: rw(r.request, () => null).next.itemId, prompt: r.body })
      }
    }
    return { accepted: true }
  }
  const events: Sink = { appendItem: no, appendTombstone: no, publish: no, tryAppendTransition }
  const acq = await a.acquire({ identity: ID, fence: 1, spawnToken: 's', events })
  await a.open({ ...S, ...acq, signal: AbortSignal.any([]) })
  const stops = () => reqs.splice(0).filter((m) => m === 'session/stop' || m === 'v4/command')
  const cancel = (live: string | null, turnId?: string) =>
    a.cancelTurn({ ...S, turnId, resolveLiveTurnId: async () => live })
  const dispose = async () => (hold.resolve(), await a.closeAll())
  return { a, h, rs, ps, stops, cancel, [Symbol.asyncDispose]: dispose }
}

it('routes prompt Cancel to dismissPrompt without stopping active turn or sibling prompts', async () => {
  await using z = await openZcode()
  z.h.onNotification?.('session/event', { type: 'turn.started', payload: { turnId: 't1' } })
  z.h.onRequest?.('interaction/requestPermission', PERM, 10)
  z.h.onRequest?.('interaction/requestPermission', PERM, 11)
  z.h.onRequest?.('interaction/requestUserInput', { requestId: 'r2', prompt: 'Pick?' }, 20)
  await Promise.resolve()
  const [perm, ask] = z.ps
  expect(z.ps.map(z.a.routePromptCancel)).toEqual([{ kind: 'dismiss' }, { kind: 'dismiss' }])
  let commits = 0
  const commit = async () => void (commits += 1)
  await z.a.dismissPrompt({ ...S, itemId: perm!.itemId, answer: true, commit })
  expect([commits, z.stops(), z.a.liveTurnId('s')]).toEqual([1, [], 'p:zcode:t1'])
  expect([z.rs.length, z.rs[0], z.rs[1]]).toEqual([2, [10, DENY], [11, DENY]])
  await z.a.dismissPrompt({ ...S, itemId: ask!.itemId, answer: true, commit: no })
  expect(z.stops()).toEqual([])
  expect(z.rs[2]).toEqual([20, { action: 'decline', reason: 'Cancelled by user' }])
})

it('refuses stale turnId and closing sessions on cancelTurn while stopping live/untargeted Stops', async () => {
  await using z = await openZcode()
  z.h.onNotification?.('session/event', { type: 'turn.started', payload: { turnId: 't2' } })
  z.h.onRequest?.('interaction/requestPermission', PERM, 30)
  await Promise.resolve()
  const [t1, t2] = ['p:zcode:t1', 'p:zcode:t2']
  expect(await z.cancel(t2, t1)).toEqual({ cancelled: false, refusal: { turnNotRunning: true } })
  expect([z.stops(), z.rs]).toEqual([[], []])
  expect(await z.cancel(t2, t2)).toEqual({ cancelled: true, turnId: t2 })
  expect([z.stops(), z.rs]).toEqual([STOPS, [[30, DENY]]])
  z.h.onNotification?.('session/event', { type: 'turn.completed', payload: { turnId: 't2' } })
  expect([await z.cancel(null), z.stops()]).toEqual([{ cancelled: true }, STOPS])
  void z.a.closeSession('s')
  expect([await z.cancel(null), z.stops()]).toEqual([{ cancelled: false }, []])
})
