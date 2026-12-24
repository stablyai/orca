import { describe, expect, it, vi } from 'vitest'
import type { PtyProviderBufferSnapshot } from '../../../providers/pty/provider-contract'
import { OrcaRuntimeService } from '../../orca-runtime'
import { seedHeadlessTerminalFromSpawnResult } from '../../../ipc/pty/pane/terminal-spawn-restore'
import { registerBoundPty } from '../layout/bind-first-pane.test-fixture'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../layout/orca-runtime-layout-owner-start-fixture'

const snapshotSubscribed = (runtime: OrcaRuntimeService, ptyId: string): boolean =>
  runtime.getTerminalSideEffectSnapshot(ptyId)?.mode2031Subscribed === true

const SHELL = { kind: 'shell' as const, name: 'zsh', pgid: 100 }
const TUI = { kind: 'non-shell' as const, name: 'omp', pgid: 200 }

/** A runtime whose host reads the PTY's foreground fresh from its pty master. */
function runtimeWithForeground(front: { current: typeof SHELL | typeof TUI }): OrcaRuntimeService {
  const runtime = new OrcaRuntimeService()
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => front.current.name,
    getSize: () => ({ cols: 80, rows: 24 }),
    resize: () => true,
    supportsForegroundObservation: () => true,
    inspectProcess: async (ptyId: string) => ({
      foregroundProcess: front.current.name,
      hasChildProcesses: true,
      foregroundObservation: {
        ptyId,
        ptyIncarnationId: 'incarnation-1',
        authorityGeneration: 'generation-1',
        observationEpoch: 1,
        capturedAgeMs: 0,
        verdict: 'observed' as const,
        source: 'pty-master' as const,
        foregroundKind: front.current.kind,
        processName: front.current.name,
        foregroundPgid: front.current.pgid
      }
    })
  })
  return runtime
}

/** The stubbed foreground reads resolve in microtasks; let a subscribe's or a recheck's read land. */
async function settleReads(): Promise<void> {
  for (let tick = 0; tick < 10; tick += 1) {
    await Promise.resolve()
  }
}

describe('mode-2031 subscription held by the PTY owner', () => {
  it('hands a reattaching viewer the standing subscription until the program withdraws it', () => {
    // No viewer consumes side effects here: a subscription made while nobody watches must still count.
    const runtime = new OrcaRuntimeService()
    runtime.onPtyData('pty-1', 'prompt \x1b[?2031h', 1)
    expect(snapshotSubscribed(runtime, 'pty-1')).toBe(true)
    // Later output without 2031 bytes, and a second snapshot (another reattach), keep it.
    runtime.onPtyData('pty-1', 'more output\r\n', 2)
    expect(snapshotSubscribed(runtime, 'pty-1')).toBe(true)

    runtime.onPtyData('pty-1', '\x1b[?2031l', 3)
    expect(snapshotSubscribed(runtime, 'pty-1')).toBe(false)
  })

  it('treats a terminal reset as a withdrawal, as the emulator does', () => {
    // A TUI killed without ?2031l leaves `reset` behind it; catch-ups must not type ?997 at the shell.
    const runtime = new OrcaRuntimeService()
    runtime.onPtyData('pty-reset', '\x1b[?2031h', 1)
    runtime.onPtyData('pty-reset', '\x1b', 2)
    runtime.onPtyData('pty-reset', 'c$ ', 3)
    expect(snapshotSubscribed(runtime, 'pty-reset')).toBe(false)

    // A soft reset (DECSTR) clears it too, as it does xterm's own mode.
    runtime.onPtyData('pty-reset', '\x1b[?2031h', 4)
    runtime.onPtyData('pty-reset', '\x1b[!', 5)
    runtime.onPtyData('pty-reset', 'p$ ', 6)
    expect(snapshotSubscribed(runtime, 'pty-reset')).toBe(false)
  })

  it('records the daemon’s facts while it holds scan authority', () => {
    const runtime = new OrcaRuntimeService()
    runtime.emitDaemonPtyTransientFact('pty-bg', { kind: '2031-subscribe' })
    expect(snapshotSubscribed(runtime, 'pty-bg')).toBe(true)
    runtime.emitDaemonPtyTransientFact('pty-bg', { kind: '2031-unsubscribe' })
    expect(snapshotSubscribed(runtime, 'pty-bg')).toBe(false)
  })

  it('drops the subscription when the process exits', async () => {
    const runtime = new OrcaRuntimeService()
    runtime.onPtyData('pty-exit', '\x1b[?2031h', 1)
    await runtime.onPtyExit('pty-exit', 0)
    expect(snapshotSubscribed(runtime, 'pty-exit')).toBe(false)
  })

  it('drops the subscription when a new process takes over the same id', () => {
    const { runtime } = setupLayoutOwnerRuntime()
    const ptyId = `${WORKTREE_ID}@@2031`
    registerBoundPty(runtime, ptyId, WORKTREE_ID, null, {
      tabId: 'tab-2031',
      leafId: '11111111-1111-4111-8111-111111111111',
      incarnationId: 'first'
    })
    runtime.onPtyData(ptyId, '\x1b[?2031h', 1)
    expect(snapshotSubscribed(runtime, ptyId)).toBe(true)

    // A fresh spawn reusing the id never subscribed; theme reports must not reach it.
    runtime.onPtySpawned(ptyId, 'second')
    expect(snapshotSubscribed(runtime, ptyId)).toBe(false)
  })

  it('learns a standing subscription from the daemon’s reattach result after a restart', () => {
    // A restarted main has no tracker for the surviving session; only the daemon saw the DECSET.
    const runtime = new OrcaRuntimeService()
    seedHeadlessTerminalFromSpawnResult(runtime, {
      id: 'pty-restarted',
      isReattach: true,
      snapshotMode2031Subscribed: true
    })
    expect(snapshotSubscribed(runtime, 'pty-restarted')).toBe(true)
  })

  it('stops handing out a subscription whose program left the foreground without withdrawing', async () => {
    const front: { current: typeof SHELL | typeof TUI } = { current: TUI }
    const runtime = runtimeWithForeground(front)
    runtime.onPtyData('pty-killed', '\x1b[?2031h', 1)
    await settleReads()

    front.current = SHELL
    runtime.emitDaemonPtyTransientFact('pty-killed', { kind: 'command-finished', exitCode: 137 })
    await settleReads()
    // A reattach, remount or reload must not re-seed it for the shell now in front.
    expect(snapshotSubscribed(runtime, 'pty-killed')).toBe(false)
  })

  it('does not re-seed a restarted main from the daemon when the shell is back in front', async () => {
    const runtime = runtimeWithForeground({ current: SHELL })
    seedHeadlessTerminalFromSpawnResult(runtime, {
      id: 'pty-restarted-shell',
      isReattach: true,
      snapshotMode2031Subscribed: true
    })
    await settleReads()
    expect(snapshotSubscribed(runtime, 'pty-restarted-shell')).toBe(false)
  })

  it('keeps a withdrawal read during the reattach over the daemon’s older flag', () => {
    const runtime = new OrcaRuntimeService()
    runtime.onPtyData('pty-live-withdraw', '\x1b[?2031l$ ', 1)
    seedHeadlessTerminalFromSpawnResult(runtime, {
      id: 'pty-live-withdraw',
      isReattach: true,
      snapshotMode2031Subscribed: true
    })
    expect(snapshotSubscribed(runtime, 'pty-live-withdraw')).toBe(false)
  })

  it('keeps the shell’s own subscription across a reattach this main watched it make', async () => {
    const runtime = runtimeWithForeground({ current: SHELL })
    runtime.onPtyData('pty-fish-reattach', '\x1b[?2031h', 1)
    await settleReads()

    // A reload reattaches the PTY; the daemon's emulator still reports the subscription.
    seedHeadlessTerminalFromSpawnResult(runtime, {
      id: 'pty-fish-reattach',
      isReattach: true,
      snapshotMode2031Subscribed: true
    })
    await settleReads()
    expect(snapshotSubscribed(runtime, 'pty-fish-reattach')).toBe(true)
  })

  it('keeps a retired subscription retired across a reattach while another program is in front', async () => {
    const front: { current: typeof SHELL | typeof TUI } = { current: TUI }
    const runtime = runtimeWithForeground(front)
    runtime.onPtyData('pty-retired-reattach', '\x1b[?2031h', 1)
    await settleReads()
    front.current = SHELL
    runtime.emitDaemonPtyTransientFact('pty-retired-reattach', {
      kind: 'command-finished',
      exitCode: 137
    })
    await settleReads()

    // Another program now holds the foreground; the daemon's emulator never heard of the retirement.
    front.current = { kind: 'non-shell', name: 'vim', pgid: 300 }
    seedHeadlessTerminalFromSpawnResult(runtime, {
      id: 'pty-retired-reattach',
      isReattach: true,
      snapshotMode2031Subscribed: true
    })
    await settleReads()
    expect(snapshotSubscribed(runtime, 'pty-retired-reattach')).toBe(false)
  })

  it('publishes a daemon image’s own 2031 state, which main’s record can only veto', async () => {
    const runtime = new OrcaRuntimeService()
    runtime.onPtyData('pty-image', '\x1b[?2031h', 1)
    const image = { data: 'image', cols: 80, rows: 24, seq: 5, source: 'headless' as const }
    const provider = vi.spyOn(
      runtime as unknown as {
        serializeProviderTerminalBuffer: () => Promise<PtyProviderBufferSnapshot | null>
      },
      'serializeProviderTerminalBuffer'
    )

    // The image already holds a withdrawal main has not read yet.
    provider.mockResolvedValueOnce({ ...image, mode2031Subscribed: false })
    expect(
      (await runtime.serializeAuthoritativeTerminalBuffer('pty-image'))?.mode2031Subscribed
    ).toBe(false)

    // An older daemon reports nothing: the image's 2031 state is unknown, not main's.
    provider.mockResolvedValueOnce(image)
    expect(await runtime.serializeAuthoritativeTerminalBuffer('pty-image')).not.toHaveProperty(
      'mode2031Subscribed'
    )

    // Main's record says unsubscribed (here a withdrawal; a retirement never reaches the daemon's emulator).
    runtime.onPtyData('pty-image', '\x1b[?2031l', 2)
    provider.mockResolvedValueOnce({ ...image, mode2031Subscribed: true })
    expect(
      (await runtime.serializeAuthoritativeTerminalBuffer('pty-image'))?.mode2031Subscribed
    ).toBe(false)
  })

  it.each([
    ['a subscribe', '\x1b[?2031h', true],
    ['a subscribe the same chunk withdraws', '\x1b[?2031h\x1b[?2031l', false]
  ])(
    'carries %s from output the renderer seed already painted into main’s model',
    async (_name, chunk, subscribed) => {
      const prompt = 'prompt\r\n> '
      const runtime = new OrcaRuntimeService()
      runtime.setPtyController({
        write: () => true,
        kill: () => true,
        getForegroundProcess: async () => null,
        getSize: () => ({ cols: 80, rows: 24 }),
        hasRendererSerializer: () => true,
        // The renderer parsed both chunks before serializing; its image omits the DECSET.
        serializeBuffer: async () => ({
          data: prompt,
          cols: 80,
          rows: 24,
          seq: prompt.length + chunk.length
        })
      })
      try {
        runtime.onPtyData('pty-seeded', prompt, 1)
        runtime.onPtyData('pty-seeded', chunk, 2)
        expect((await runtime.serializeTerminalBuffer('pty-seeded'))?.mode2031Subscribed).toBe(
          subscribed
        )
      } finally {
        await runtime.onPtyExit('pty-seeded', 0)
      }
    }
  )

  it('keeps a restarted main’s subscription while a program holds the foreground', async () => {
    const runtime = runtimeWithForeground({ current: TUI })
    seedHeadlessTerminalFromSpawnResult(runtime, {
      id: 'pty-restarted-tui',
      isReattach: true,
      snapshotMode2031Subscribed: true
    })
    await settleReads()
    expect(snapshotSubscribed(runtime, 'pty-restarted-tui')).toBe(true)
  })
})
