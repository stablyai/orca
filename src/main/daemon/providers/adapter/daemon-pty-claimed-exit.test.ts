import '../../pty-subprocess/testing/mock-descendant-sweep'
import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_SESSION_CLAIM_DIGEST_VERSION } from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { DaemonClient } from '../../transport/client/daemon-client'
import { registerDaemonPtyAdapterHarness } from '../testing/daemon-pty-adapter-harness.test-fixture'

const harness = registerDaemonPtyAdapterHarness('orca-claimed-exit-')
const pane = 'agent-pane'
const grid = { cols: 80, rows: 24 }
const agent = {
  ...grid,
  agentSessionEnsure: {
    claim: {
      digestVersion: AGENT_SESSION_CLAIM_DIGEST_VERSION,
      keyId: 'key',
      identityDigest: 'a'.repeat(43),
      worktreeScopeDigest: 'b'.repeat(43),
      agent: 'codex' as const
    },
    surface: {
      worktreeId: 'worktree',
      tabId: 'tab',
      leafId: '8f14e45f-ceea-4a7b-9c56-1f0b3a6d2e11',
      terminalHandle: 'term_agent'
    }
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

/** Holds the daemon's answer to a screen save, which a loaded machine gives late. */
function delaySaveAnswer(): { asked: Promise<void>; answer: () => void } {
  const asked = Promise.withResolvers<void>()
  const released = Promise.withResolvers<void>()
  const request = DaemonClient.prototype.request
  vi.spyOn(DaemonClient.prototype, 'request').mockImplementation(async function (
    this: DaemonClient,
    ...args
  ) {
    const reply = await Reflect.apply(request, this, args)
    if (args[0] === 'takePendingOutput') {
      asked.resolve()
      await released.promise
    }
    return reply
  })
  return { asked: asked.promise, answer: released.resolve }
}

it('keeps a restarted terminal when a claimed spawn learns late that its first process ended', async () => {
  const { adapter } = harness
  const first = await adapter.spawn({ ...agent, sessionId: pane })
  const save = delaySaveAnswer()
  // Another tab resumes the same agent and is given this pane.
  const resumed = adapter.spawn({ ...agent, sessionId: 'another-tab' })
  await save.asked

  const exited = Promise.withResolvers<void>()
  adapter.onExit(() => exited.resolve())
  harness.subprocess.forceKill()
  await exited.promise
  const restarted = await adapter.spawn({ ...grid, sessionId: pane })
  expect(restarted.incarnationId).not.toBe(first.incarnationId)

  save.answer()
  expect(await resumed).toMatchObject({
    id: pane,
    exitedBeforeSpawnReply: true,
    incarnationId: first.incarnationId
  })
  expect(adapter.hasPty(pane)).toBe(true)
  expect(adapter.getHistoryManager()!.hasWriter(pane)).toBe(true)
})
