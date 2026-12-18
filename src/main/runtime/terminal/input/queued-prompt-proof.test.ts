import { afterEach, expect, it, vi } from 'vitest'
import { PtyInputQueue } from '../../../ipc/pty/input-queue'
import type { AgentPromptActivity } from './agent-prompt-submission-verification'
import { deliverPastedAgentPromptSubmit } from './agent-prompt-submit-delivery'
import { dispatchHeldPromptRetry } from './held-agent-prompt'

afterEach(() => {
  vi.useRealTimers()
})

const baseline: AgentPromptActivity = {
  generation: 1,
  permissionSequence: 0,
  workingSequence: 0,
  explicitWorkingStartedAt: null,
  outputSequence: 0,
  status: 'idle'
}

function holdQueue() {
  const queue = new PtyInputQueue()
  const prior = Promise.withResolvers<boolean>()
  const queued = Promise.withResolvers<void>()
  const writes: string[] = []
  void queue.run(
    'pty',
    () => prior.promise,
    () => false
  )
  const write = (data: string, guard: () => boolean) => {
    queued.resolve()
    return queue.run(
      'pty',
      () => {
        if (!guard()) {
          return false
        }
        writes.push(data)
        return true
      },
      () => false
    )
  }
  return { write, writes, queued: queued.promise, release: () => prior.resolve(true) }
}

it('submits without repasting when the original brief appears behind an outstanding write', async () => {
  const { queued, release, writes, write } = holdQueue()
  let composer = ''
  const sending = deliverPastedAgentPromptSubmit({
    initialPastedAt: 0,
    renderGate: { wait: async () => 'draft' },
    pasteIngestMs: 0,
    pasteByteLength: 5,
    prompt: 'brief',
    writeHostPlatform: 'linux',
    signal: new AbortController().signal,
    readAgent: () => 'antigravity',
    readLaunchWatch: async () => true,
    guardSubmit: async () => ({ held: null, checkNow: null, screen: null }),
    assertWritable() {},
    readActivity: () => baseline,
    catchUpPermissionIfLagging: () => null,
    assertSubmitSafe() {},
    classifyAntigravityComposer: () => (composer ? 'ready' : 'empty'),
    rearmRenderGate: () => null,
    writePaste: (guard) => write('brief', guard),
    onRepasted() {},
    writeSubmit: write
  })
  await queued
  composer = 'brief'
  release()
  expect(await sending).toMatchObject({ pasteWrites: 1, withheldFor: null })
  expect(writes).toEqual(['\r'])
})

it.each(['working', 'turn finished', 'deadline', 'draft changed', 'draft held'])(
  'revalidates a queued retry after %s',
  async (change) => {
    const { queued, release, writes, write } = holdQueue()
    vi.useFakeTimers({ toFake: ['Date'] })
    let current = baseline
    const sending = dispatchHeldPromptRetry(
      { baseline, readActivity: () => current, heldBudgetMs: 3000, prompt: 'brief' },
      undefined,
      Date.now() + 3000,
      0,
      async () => change === 'draft held',
      (guard) => write('\r', guard)
    )
    await queued
    if (change === 'deadline') {
      vi.setSystemTime(Date.now() + 3000)
    }
    current = {
      ...baseline,
      status: change === 'working' ? 'working' : 'idle',
      workingSequence: change === 'turn finished' ? 1 : 0,
      outputSequence: change.startsWith('draft') ? 1 : 0
    }
    release()
    await sending
    expect(writes).toEqual(change === 'draft held' ? ['\r'] : [])
  }
)
