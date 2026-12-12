// A follow-up typed straight into the agent's terminal waits for the agent to be in front. The read
// that proves it awaits, so the request is asked again after it, right before anything is written.
import { afterEach, expect, it, vi } from 'vitest'
import {
  deliverStartupFollowupPrompt,
  type WorktreeStartupReadinessHost
} from './runtime-worktree-startup-readiness'

afterEach(() => {
  vi.restoreAllMocks()
})

/** A host that proves no agent by reading its PTY, so a follow-up waits for the process in front of it. */
function provingHost(getForegroundProcess: WorktreeStartupReadinessHost['getForegroundProcess']) {
  const writes: string[] = []
  const host: WorktreeStartupReadinessHost = {
    getPtyId: () => 'pty-1',
    getForegroundProcess,
    subscribeToData: () => () => {},
    readRecentOutput: () => undefined,
    write: (_ptyId, data) => {
      writes.push(data)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a direct-write follow-up asks the runtime only for these two proofs.
  const runtime = {
    launchedAgentHostProvesAgent: () => false,
    launchedAgentHostProvesShellAlone: () => false
  } as unknown as Parameters<typeof deliverStartupFollowupPrompt>[0]
  return { host, runtime, writes }
}

const followup = { agent: 'claude' as const, prompt: 'Check' }

it('sends the follow-up once the agent is in front and its request is live', async () => {
  const { host, runtime, writes } = provingHost(async () => 'claude')

  await expect(
    deliverStartupFollowupPrompt(runtime, host, 'term-1', followup, {
      signal: new AbortController().signal
    })
  ).resolves.toBe(true)
  expect(writes).toEqual(['Check\r'])
})

it('sends no follow-up once its request ends while the process in front is read', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const request = new AbortController()
  const { host, runtime, writes } = provingHost(async () => {
    // The read still finds the agent in front, though the request ended during it.
    request.abort()
    return 'claude'
  })

  await expect(
    deliverStartupFollowupPrompt(runtime, host, 'term-1', followup, { signal: request.signal })
  ).resolves.toBe(false)
  expect(writes).toEqual([])
})
