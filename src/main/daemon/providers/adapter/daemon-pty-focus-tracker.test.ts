import '../../pty-subprocess/testing/mock-descendant-sweep'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DaemonPtyAdapter } from './daemon-pty-adapter'
import { DaemonPtyFocusTracker } from './daemon-pty-focus-tracker'
import { DaemonServer } from '../../server/daemon-server'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import {
  createRecordingMockSubprocess,
  type RecordingMockSubprocess
} from '../testing/daemon-pty-adapter-harness.test-fixture'
import { RuntimeTerminalWriter } from '../../../runtime/terminal/input/runtime-terminal-writer'
import { createTerminalWriteGuards } from '../../../runtime/terminal/input/terminal-input-admission'

function sendMobileInput(adapter: DaemonPtyAdapter, sessionId: string, text: string) {
  const driver = { kind: 'mobile' as const, clientId: 'phone-1' }
  const writer = new RuntimeTerminalWriter(
    (id, data) => adapter.write(id, data),
    () => process.platform,
    () => null,
    (id, data) => adapter.writeWithSettlement(id, data)
  )
  return writer.writeAction(
    sessionId,
    { text, enter: false, interrupt: false },
    text,
    createTerminalWriteGuards(
      { getDriver: () => driver },
      { inputKind: 'driving', inputSource: 'mobile', requireWriteSettlement: true },
      (id) => adapter.prepareInput(id) ?? undefined,
      () => 1,
      text
    )
  )
}

let stop: (() => Promise<void>) | undefined
afterEach(async () => {
  await stop?.()
  stop = undefined
})

async function startServer() {
  const dir = mkdtempSync(join(tmpdir(), 'daemon-focus-correctness-'))
  const socketPath = getDaemonSocketPath(dir)
  const tokenPath = join(dir, 'test.token')
  let subprocess!: RecordingMockSubprocess
  const server = new DaemonServer({
    socketPath,
    tokenPath,
    spawnSubprocess: () => {
      subprocess = createRecordingMockSubprocess()
      return subprocess
    },
    hostTerminalLedgerDir: join(dir, 'terminals')
  })
  await server.start()
  const adapters: DaemonPtyAdapter[] = []
  stop = async () => {
    await Promise.all(adapters.map((adapter) => adapter.disconnectOnly()))
    await server.shutdown()
    rmSync(dir, { recursive: true, force: true })
  }
  return {
    createAdapter: () => {
      const adapter = new DaemonPtyAdapter({ socketPath, tokenPath })
      adapters.push(adapter)
      return adapter
    },
    get subprocess() {
      return subprocess
    }
  }
}

describe('daemon PTY focus-preparation tracking', () => {
  it('restores focus and waits for redraw before mobile bytes after reportFocusLost', async () => {
    const harness = await startServer()
    const adapter = harness.createAdapter()
    await adapter.spawn({ sessionId: 'pty-1', cols: 80, rows: 24 })
    harness.subprocess.emitData('\x1b[?1004h')

    await adapter.reportFocusLost('pty-1')
    expect(harness.subprocess.writes).toEqual(['\x1b[O'])

    let settled = false
    const pending = sendMobileInput(adapter, 'pty-1', 'hello').finally(() => {
      settled = true
    })
    await vi.waitFor(() => {
      expect(harness.subprocess.writes).toEqual(['\x1b[O', '\x1b[I'])
    })
    expect(settled).toBe(false)

    harness.subprocess.emitData('redrawn')
    expect((await pending)?.outcome).toBe('accepted')
    await vi.waitFor(() => {
      expect(harness.subprocess.writes).toEqual(['\x1b[O', '\x1b[I', 'hello'])
    })
  })

  it('restores focus before mobile bytes after disconnect and reattach', async () => {
    const harness = await startServer()
    const first = harness.createAdapter()
    await first.spawn({ sessionId: 'pty-1', cols: 80, rows: 24 })
    harness.subprocess.emitData('\x1b[?1004h')

    await first.disconnectOnly()
    await vi.waitFor(() => {
      expect(harness.subprocess.writes).toEqual(['\x1b[O'])
    })

    const second = harness.createAdapter()
    await second.attach('pty-1')

    const pending = sendMobileInput(second, 'pty-1', 'after-reattach')
    await vi.waitFor(() => {
      expect(harness.subprocess.writes).toEqual(['\x1b[O', '\x1b[I'])
    })
    harness.subprocess.emitData('redrawn')
    expect((await pending)?.outcome).toBe('accepted')
    await vi.waitFor(() => {
      expect(harness.subprocess.writes).toEqual(['\x1b[O', '\x1b[I', 'after-reattach'])
    })
  })

  it('restores focus before mobile bytes after another viewer attaches and detaches', async () => {
    const harness = await startServer()
    const first = harness.createAdapter()
    await first.spawn({ sessionId: 'pty-1', cols: 80, rows: 24 })
    harness.subprocess.emitData('\x1b[?1004h')

    const second = harness.createAdapter()
    await second.attach('pty-1')
    await second.disconnectOnly()
    await vi.waitFor(() => {
      expect(harness.subprocess.writes).toEqual(['\x1b[O'])
    })

    const pending = sendMobileInput(first, 'pty-1', 'after-other-viewer')
    await vi.waitFor(() => {
      expect(harness.subprocess.writes).toEqual(['\x1b[O', '\x1b[I'])
    })
    harness.subprocess.emitData('redrawn')
    expect((await pending)?.outcome).toBe('accepted')
    await vi.waitFor(() => {
      expect(harness.subprocess.writes).toEqual(['\x1b[O', '\x1b[I', 'after-other-viewer'])
    })
  })

  it('fences stale preparation completions across concurrent blur, reset, and session reuse', () => {
    const tracker = new DaemonPtyFocusTracker()

    // Concurrent blur invalidates an in-flight preparation so it cannot mark the session clean.
    const inflight = tracker.beginPreparation('pty-1')
    tracker.observeWrite('pty-1', '\x1b[O')
    tracker.finishPreparation('pty-1', inflight, true)
    expect(tracker.isClean('pty-1')).toBe(false)

    // Overlapping preparations keep the session dirty until the last in-flight preparation settles.
    const prepA = tracker.beginPreparation('pty-1')
    const prepB = tracker.beginPreparation('pty-1')
    tracker.finishPreparation('pty-1', prepA, true)
    expect(tracker.isClean('pty-1')).toBe(false)
    tracker.finishPreparation('pty-1', prepB, true)
    expect(tracker.isClean('pty-1')).toBe(true)

    // Releasing a captured epoch prevents a later markClean from promoting it.
    tracker.invalidate('pty-1')
    const released = tracker.captureEpoch('pty-1')
    tracker.releaseEpoch('pty-1', released)
    tracker.markClean('pty-1', released)
    expect(tracker.isClean('pty-1')).toBe(false)

    // Focus-in write while a preparation is in flight must not skip awaiting that preparation.
    const active = tracker.beginPreparation('pty-1')
    const focusIn = tracker.observeWrite('pty-1', '\x1b[I')
    expect(focusIn).toBeDefined()
    tracker.markClean('pty-1', focusIn!)
    expect(tracker.isClean('pty-1')).toBe(false)
    tracker.finishPreparation('pty-1', active, true)
    expect(tracker.isClean('pty-1')).toBe(true)

    // Forgetting and reusing an ID isolates the replacement session from the old preparation token.
    const oldPrep = tracker.beginPreparation('pty-1')
    tracker.forget('pty-1')
    const newPrep = tracker.beginPreparation('pty-1')
    tracker.finishPreparation('pty-1', oldPrep, true)
    expect(tracker.isClean('pty-1')).toBe(false)
    const newFocusIn = tracker.observeWrite('pty-1', '\x1b[I')
    tracker.markClean('pty-1', newFocusIn!)
    // Still blocked because newPrep is in flight (oldPrep must not have decremented newPrep's count).
    expect(tracker.isClean('pty-1')).toBe(false)
    tracker.finishPreparation('pty-1', newPrep, true)
    expect(tracker.isClean('pty-1')).toBe(true)

    // Connection reset invalidates every clean session and any prior token.
    const beforeReset = tracker.captureEpoch('pty-1')
    tracker.reset()
    expect(tracker.isClean('pty-1')).toBe(false)
    tracker.markClean('pty-1', beforeReset)
    expect(tracker.isClean('pty-1')).toBe(false)
  })

  it('returns malformed agentSessionEnsure replies without throwing or marking clean', async () => {
    const tracker = new DaemonPtyFocusTracker()
    const malformed = { isNew: true, agentSessionEnsure: { owner: null } }
    await expect(tracker.trackCreateOrAttach('pty-1', async () => malformed)).resolves.toBe(
      malformed
    )
    expect(tracker.isClean('pty-1')).toBe(false)
  })
})
