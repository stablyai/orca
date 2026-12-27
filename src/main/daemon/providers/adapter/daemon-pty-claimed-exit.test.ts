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

/** Holds the daemon's answer about a terminal's folder, which a loaded machine gives late. */
function delayFolderAnswer(): { asked: Promise<void>; answer: () => void } {
  const asked = Promise.withResolvers<void>()
  const answered = Promise.withResolvers<{ cwd: null }>()
  const request = DaemonClient.prototype.request
  vi.spyOn(DaemonClient.prototype, 'request').mockImplementation(function (
    this: DaemonClient,
    ...args
  ) {
    if (args[0] !== 'getCwd') {
      return Reflect.apply(request, this, args)
    }
    asked.resolve()
    return answered.promise
  })
  return { asked: asked.promise, answer: () => answered.resolve({ cwd: null }) }
}

it('keeps a restarted terminal when a claimed spawn learns late that its first process ended', async () => {
  const { adapter } = harness
  const first = await adapter.spawn({ ...agent, sessionId: pane })
  const folder = delayFolderAnswer()
  // Another tab resumes the same agent and is given this pane.
  const resumed = adapter.spawn({ ...agent, sessionId: 'another-tab' })
  await folder.asked

  const exited = Promise.withResolvers<void>()
  adapter.onExit(() => exited.resolve())
  harness.subprocess.forceKill()
  await exited.promise
  const restarted = await adapter.spawn({ ...grid, sessionId: pane })
  expect(restarted.incarnationId).not.toBe(first.incarnationId)

  folder.answer()
  expect(await resumed).toMatchObject({
    id: pane,
    exitedBeforeSpawnReply: true,
    incarnationId: first.incarnationId
  })
  expect(adapter.hasPty(pane)).toBe(true)
  expect(adapter.getHistoryManager()!.hasWriter(pane)).toBe(true)
})
