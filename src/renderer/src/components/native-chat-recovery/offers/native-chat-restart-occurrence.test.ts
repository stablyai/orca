import { beforeEach, expect, it, vi } from 'vitest'
import type { ResumeCandidate } from '../tree/native-chat-resume-on-restart-grouping'
import type { RestartContinuationBatchResult } from '../runs/native-chat-restart-continuation-chunks'
import type * as HostOffer from './native-chat-restart-host-offer'
import type * as Chunks from '../runs/native-chat-restart-continuation-chunks'
import type * as RemoteOffer from './native-chat-remote-restart-offer'
import { startRestartContinue } from './native-chat-restart-action-turn'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

const sent: string[][] = []
const replies: ((result: RestartContinuationBatchResult) => void)[] = []
/** Answers the oldest action still waiting for its reply. */
const reply = (result: RestartContinuationBatchResult): void => replies.shift()?.(result)

vi.mock('../runs/native-chat-restart-continuation-chunks', async (actual) => ({
  ...(await actual<typeof Chunks>()),
  continueRestartChunks: (_target: unknown, ids: readonly string[]) => {
    sent.push([...ids])
    return new Promise<RestartContinuationBatchResult>((resolve) => {
      replies.push(resolve)
    })
  }
}))
vi.mock('../runs/native-chat-resume-run-status-watch', () => ({
  watchResumeRunStatus: () => () => {}
}))
const dismissed: (readonly string[] | undefined)[] = []
let dismissReply: () => void = () => {}
vi.mock('./native-chat-restart-host-offer', async (actual) => ({
  ...(await actual<typeof HostOffer>()),
  readRestartHostOffer: async () => ({
    candidates: offered,
    failed: [],
    available: true
  }),
  dismissRestartHostOffer: (_target: unknown, ids?: readonly string[]) => {
    dismissed.push(ids)
    return new Promise((resolve) => {
      dismissReply = () => resolve({ candidates: [], failed: [], listedAt: 1 })
    })
  }
}))
vi.mock('./native-chat-remote-restart-offer', async (actual) => ({
  ...(await actual<typeof RemoteOffer>()),
  createRemoteRestartOfferLifecycle: () => ({
    dispose: () => {},
    observeRuntimeStatus: () => {}
  }),
  readDesktopCreatedChatIds: async () => new Set<string>()
}))
let activity: () => void
vi.mock('./native-chat-resume-offered-chat-watch', () => ({
  createOfferedChatWatch: ({ refresh }: { refresh: () => void }) => {
    activity = refresh
    return { sync: () => {}, release: () => {} }
  }
}))
vi.mock('@/runtime/native-chat/status/structured-agent-session-status-feed', () => ({
  getStructuredAgentSessionStatusFeed: () => undefined
}))
const dialogRequests: string[] = []
vi.mock('../dialogs/native-chat-resume-on-restart-dialog', () => ({
  requestNativeChatResumeOnRestartDialog: (key: string) => dialogRequests.push(key),
  consumeNativeChatResumeOnRestartDialogRequest: () => {}
}))
vi.mock('./native-chat-launch-resume-decision', () => ({
  markNativeChatLaunchResumeDecided: () => {}
}))

const chat = (sessionId: string): ResumeCandidate => ({
  sessionId,
  workspaceId: 'example-workspace',
  agent: 'claude',
  trigger: 'update',
  latestPrompt: 'Example prompt',
  recordedAt: 1
})
let offered: ResumeCandidate[] = []

async function occurrence(target: RuntimeClientTarget = { kind: 'local' }) {
  const { createNativeChatRestartOccurrence } = await import('./native-chat-restart-occurrence')
  const store = createNativeChatRestartOccurrence(target, 'key', new Set())
  await store.readNativeChatRestartOffer()
  return store
}

beforeEach(() => {
  sent.length = 0
  replies.length = 0
  dismissed.length = 0
  dialogRequests.length = 0
  offered = [chat('a'), chat('b'), chat('failed')]
})

it('sends a chat once when Retry is activated again before it settles, and another beside it', async () => {
  const store = await occurrence()
  void store.continueNativeChatRestartOffer(['failed'])
  void store.continueNativeChatRestartOffer(['failed'])
  void store.continueNativeChatRestartOffer(['b'])

  expect(sent).toEqual([['failed'], ['b']])
  store.dispose()
})

it('reports earlier successes after a retry settles', async () => {
  const store = await occurrence()
  const first = store.continueNativeChatRestartOffer(['a', 'b', 'failed'])
  reply({
    attempted: ['a', 'b', 'failed'],
    continued: [
      { sessionId: 'a', outcome: 'continued' },
      { sessionId: 'b', outcome: 'continued' },
      { sessionId: 'failed', outcome: 'refused' }
    ],
    skipped: new Set()
  })
  await first

  offered = [chat('failed')]
  const retry = store.continueNativeChatRestartOffer(['failed'])
  reply({
    attempted: ['failed'],
    continued: [{ sessionId: 'failed', outcome: 'continued' }],
    skipped: new Set()
  })
  await retry

  const run = store.getNativeChatRestartRun()
  expect(sent).toEqual([['a', 'b', 'failed'], ['failed']])
  expect(run?.entries.map((entry) => entry.candidate.sessionId)).toEqual(['a', 'b', 'failed'])
  expect(run?.continued?.map((entry) => entry.outcome)).toEqual([
    'continued',
    'continued',
    'continued'
  ])
  store.dispose()
})

it('lets neither a dismissal nor a resume start while the other is in flight', async () => {
  const store = await occurrence()
  const resume = store.continueNativeChatRestartOffer(['failed'])
  void store.dismissNativeChatRestartOffer(['b'])
  expect(dismissed).toEqual([])
  reply({
    attempted: ['failed'],
    continued: [{ sessionId: 'failed', outcome: 'continued' }],
    skipped: new Set()
  })
  await resume
  expect(store.getNativeChatRestartRun()?.continued).toEqual([
    { sessionId: 'failed', outcome: 'continued' }
  ])

  const dismissal = store.dismissNativeChatRestartOffer(['b'])
  void store.continueNativeChatRestartOffer(['a'])
  expect(sent).toEqual([['failed']])
  dismissReply()
  await dismissal
  store.dispose()
})

it("follows the host's own launch action once the action in flight settles", async () => {
  const store = await occurrence()
  const dismissal = store.dismissNativeChatRestartOffer(['b'])
  const launch = store.continueNativeChatRestartOffer(['a'], 'launch', [chat('a')])
  await Promise.resolve()
  expect(sent).toEqual([])
  dismissReply()
  await dismissal
  await vi.waitFor(() => expect(sent).toEqual([['a']]))
  reply({
    attempted: ['a'],
    continued: [{ sessionId: 'a', outcome: 'continued' }],
    skipped: new Set()
  })
  await launch
  expect(store.getNativeChatRestartRun()?.continued).toEqual([
    { sessionId: 'a', outcome: 'continued' }
  ])
  store.dispose()
})

it("keeps a user resume's results when the host's launch action follows it", async () => {
  const store = await occurrence()
  const resume = store.continueNativeChatRestartOffer(['b'])
  const launch = store.continueNativeChatRestartOffer(['a'], 'launch', [chat('a')])
  expect(sent).toEqual([['b']])
  reply({
    attempted: ['b'],
    continued: [{ sessionId: 'b', outcome: 'continued' }],
    skipped: new Set()
  })
  await resume
  await vi.waitFor(() => expect(sent).toEqual([['b'], ['a']]))
  reply({
    attempted: ['a'],
    continued: [{ sessionId: 'a', outcome: 'continued' }],
    skipped: new Set()
  })
  await launch
  const run = store.getNativeChatRestartRun()
  expect(run?.entries.map((entry) => entry.candidate.sessionId)).toEqual(['b', 'a'])
  expect(run?.continued?.map((entry) => entry.outcome)).toEqual(['continued', 'continued'])
  store.dispose()
})

it('follows a waiting launch action even when another action takes the turn first', async () => {
  const store = await occurrence()
  const first = store.dismissNativeChatRestartOffer(['b'])
  const launch = store.continueNativeChatRestartOffer(['a'], 'launch', [chat('a')])
  let second: Promise<void> = Promise.resolve()
  const handoff = first.then(() => {
    second = store.dismissNativeChatRestartOffer(['c'])
  })
  dismissReply()
  await handoff
  expect(dismissed).toEqual([['b'], ['c']])
  expect(sent).toEqual([])
  dismissReply()
  await second
  await vi.waitFor(() => expect(sent).toEqual([['a']]))
  reply({
    attempted: ['a'],
    continued: [{ sessionId: 'a', outcome: 'continued' }],
    skipped: new Set()
  })
  await launch
  expect(store.getNativeChatRestartRun()?.continued).toEqual([
    { sessionId: 'a', outcome: 'continued' }
  ])
  store.dispose()
})

it('lets a waiting launch action return when the occurrence is disposed', async () => {
  const store = await occurrence()
  void store.dismissNativeChatRestartOffer(['b'])
  const launch = store.continueNativeChatRestartOffer(['a'], 'launch', [chat('a')])
  store.dispose()
  await launch
  expect(sent).toEqual([])
})

it('reports a Resume refused while a dismissal holds the turn with no running row', async () => {
  const store = await occurrence()
  const dismissal = store.dismissNativeChatRestartOffer(['b'])
  expect(store.getNativeChatRestartRun()).toBeNull()
  expect(startRestartContinue(store, ['a'])).toBe('busy')
  expect(sent).toEqual([])
  dismissReply()
  await dismissal
  // Refused, not queued: nothing is sent once the dismissal settles.
  await Promise.resolve()
  expect(sent).toEqual([])
  store.dispose()
})

it("accepts a chat's Resume once, and another chat's beside it while the first is in flight", async () => {
  const store = await occurrence()
  expect(startRestartContinue(store, ['a'])).toBe('accepted')
  expect(sent).toEqual([['a']])
  expect(startRestartContinue(store, ['a'])).toBe('busy')
  expect(startRestartContinue(store, ['b'])).toBe('accepted')
  expect(startRestartContinue(store, ['b'])).toBe('busy')
  expect(sent).toEqual([['a'], ['b']])
  reply({
    attempted: ['a'],
    continued: [{ sessionId: 'a', outcome: 'continued' }],
    skipped: new Set()
  })
  await Promise.resolve()
  expect(store.getNativeChatRestartRun()?.inFlight).toBe(true)
  reply({
    attempted: ['b'],
    continued: [{ sessionId: 'b', outcome: 'continued' }],
    skipped: new Set()
  })
  await vi.waitFor(() => expect(store.getNativeChatRestartRun()?.inFlight).toBe(false))
  expect(store.getNativeChatRestartRun()?.continued).toEqual([
    { sessionId: 'a', outcome: 'continued' },
    { sessionId: 'b', outcome: 'continued' }
  ])
  expect(startRestartContinue(store, ['b'])).toBe('accepted')
  expect(sent).toEqual([['a'], ['b'], ['b']])
  reply({ attempted: ['b'], continued: [], skipped: new Set() })
  store.dispose()
})

it('has nothing to send for an empty selection and refuses a disposed occurrence', async () => {
  const store = await occurrence()
  expect(startRestartContinue(store, [])).toBe('gone')
  store.dispose()
  expect(startRestartContinue(store, ['a'])).toBe('busy')
  expect(sent).toEqual([])
})

it('reconciles a background recovery that finishes during a manual action', async () => {
  const store = await occurrence()
  const run = store.continueNativeChatRestartOffer(['a'])
  offered = [chat('b')]
  activity()
  reply({
    attempted: ['a'],
    continued: [{ sessionId: 'a', outcome: 'continued' }],
    skipped: new Set()
  })
  await run
  expect(store.getNativeChatRestartOffer().candidates.map((row) => row.sessionId)).toEqual(['b'])
  store.dispose()
})

it("reports a server's own launch resume only when an agent did not come back", async () => {
  offered = []
  const store = await occurrence({ kind: 'environment', environmentId: 'example-server' })
  const clean = store.continueNativeChatRestartOffer(['a', 'b'], 'launch', [chat('a'), chat('b')])
  await vi.waitFor(() => expect(sent).toEqual([['a', 'b']]))
  reply({
    attempted: ['a', 'b'],
    continued: [
      { sessionId: 'a', outcome: 'continued' },
      { sessionId: 'b', outcome: 'continued' }
    ],
    skipped: new Set()
  })
  await clean
  expect(dialogRequests).toEqual([])
  expect(store.getNativeChatRestartRun()).toBeNull()

  const failed = store.continueNativeChatRestartOffer(['a', 'b'], 'launch', [chat('a'), chat('b')])
  await vi.waitFor(() => expect(sent).toHaveLength(2))
  reply({
    attempted: ['a', 'b'],
    continued: [
      { sessionId: 'a', outcome: 'continued' },
      { sessionId: 'b', outcome: 'refused' }
    ],
    skipped: new Set()
  })
  await failed
  expect(dialogRequests).toEqual(['key'])
  store.dispose()
})
