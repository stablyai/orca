import '../../pty-subprocess/testing/mock-descendant-sweep'
import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_SESSION_CLAIM_DIGEST_VERSION } from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { HistoryReader } from '../../history/restoration/history-reader'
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

/** Holds the first save of a screen on its way to disk, as a slow disk does. */
function holdFirstSave(): { reached: Promise<void>; release: () => void } {
  const reached = Promise.withResolvers<void>()
  const released = Promise.withResolvers<void>()
  const detect = HistoryReader.prototype.detectColdRestore
  vi.spyOn(HistoryReader.prototype, 'detectColdRestore').mockImplementationOnce(async function (
    this: HistoryReader,
    ...args
  ) {
    const restored = await Reflect.apply(detect, this, args)
    reached.resolve()
    await released.promise
    return restored
  })
  return { reached: reached.promise, release: released.resolve }
}

function lines(label: string): string {
  return Array.from({ length: 100 }, (_, n) => `${label}-${n}\r\n`).join('')
}

it("keeps an ended process's late screen save out of the terminal restarted in its pane", async () => {
  const { adapter } = harness
  await adapter.spawn({ ...agent, sessionId: pane })
  harness.subprocess.emitData(lines('old'))
  const save = holdFirstSave()
  // Another tab resumes the same agent and is given this pane.
  const resumed = adapter.spawn({ ...agent, sessionId: 'another-tab' })
  await save.reached

  const exited = Promise.withResolvers<void>()
  adapter.onExit(() => exited.resolve())
  harness.subprocess.forceKill()
  await exited.promise
  await adapter.spawn({ ...grid, sessionId: pane })
  harness.subprocess.emitData(lines('new'))
  save.release()
  expect(await resumed).toMatchObject({ id: pane, exitedBeforeSpawnReply: true })
  expect(adapter.hasPty(pane)).toBe(true)

  const reattached = await adapter.spawn({ ...grid, sessionId: pane })
  const saved = await new HistoryReader(harness.options.historyPath).detectColdRestore(pane, {
    ignoreCleanEnd: true
  })
  for (const screen of [reattached.snapshot, saved?.snapshotAnsi]) {
    expect(screen).not.toContain('old-')
    expect(screen?.match(/new-\d+/g)).toHaveLength(100)
  }
})
