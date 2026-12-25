/**
 * A2 reprove through the production verification chain: the real createClaudeChildTreeReaper, the
 * real ProviderRelayCloseState, and the real read-only observational ladder
 * (reprove → tree.reverify → verifyDescendantSnapshotReadonly). Only the process-table seams are
 * scripted — the close-time capture and the fresh-table reads at reprove time — because a real
 * `ps` walk cannot observe the fixture PIDs. The signal-sending module is spied wholesale so the
 * suite proves, against production code, that reprove never sends a signal to a live descendant,
 * never calls reap, and settles only on evidence the close-path ladder itself would accept.
 */
import { describe, expect, it, vi } from 'vitest'
import type { ProviderChild } from '../../provider-process/provider-child'
import type {
  ProcessTableCapture,
  ProcessTableReader
} from '../../pty/process-retirement/pty-descendant-fresh-table'
import { sendDescendantSignal } from '../../pty/process-retirement/pty-descendant-termination'
import type { ProcessTableRow } from '../../pty/process-retirement/pty-process-table-parser'
import type * as TerminationModule from '../../pty/process-retirement/pty-descendant-termination'
import { createClaudeChildTreeReaper } from '../../claude/child-process/claude-agent-sdk-exit-proof'
import { ProviderRelayCloseState } from './provider-relay-close-state'
import type { ProviderRelay } from './provider-relay'
import { reproveRelayTreeExited } from './provider-relay-reprove'

vi.mock('../../pty/process-retirement/pty-descendant-termination', async (importOriginal) => {
  const actual = await importOriginal<typeof TerminationModule>()
  return { ...actual, sendDescendantSignal: vi.fn() }
})

type ReapableChild = Pick<ProviderChild, 'pid' | 'kill' | 'leaderExited'>

const ROOT_PID = 42_990
const DESCENDANT_PID = 43_000

const DESCENDANT: ProcessTableRow = {
  pid: DESCENDANT_PID,
  ppid: ROOT_PID,
  pgid: ROOT_PID,
  startedAt: 'child-start'
}

/** What a fresh table read reports, per successive read; beyond the script the last entry repeats. */
function scriptedFreshTable(reads: ProcessTableRow[][]): ProcessTableReader {
  let call = 0
  return Object.assign(
    async (): Promise<ProcessTableCapture> => {
      const index = Math.min(call, reads.length - 1)
      call += 1
      // Reads start after the close-time capture (capturedAtMs: 1) and are strictly fresh.
      return { rows: reads[index], capturedAtMs: 1_000 + call * 100 }
    },
    { deadlineAllowanceMs: () => 0 }
  )
}

function endedFixture(
  captureRows: ProcessTableRow[],
  platform: NodeJS.Platform = 'linux'
): {
  relay: ProviderRelay
  closeState: ProviderRelayCloseState
  reapSpy: ReturnType<typeof vi.spyOn>
  rootExited: () => void
  capture: () => Promise<void>
} {
  let exited = false
  const child: ReapableChild = { pid: ROOT_PID, kill: () => true, leaderExited: false }
  const reaper = createClaudeChildTreeReaper(child, {
    site: 'reprove-transition',
    platform,
    exited: () => exited,
    captureDescendants: async () => ({
      root: { pid: ROOT_PID, startedAt: 'root-start' },
      rootPgid: ROOT_PID,
      descendants: captureRows,
      capturedAtMs: 1
    })
  })
  const reapSpy = vi.spyOn(reaper, 'reap')
  const closeState = new ProviderRelayCloseState()
  const bare = {
    live: false,
    disposed: false,
    attachment: null,
    options: { tree: reaper },
    closeState
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reprove reads only these ProviderRelay members.
  const relay = bare as unknown as ProviderRelay
  return {
    relay,
    closeState,
    reapSpy,
    rootExited: () => (exited = true),
    capture: () => reaper.capture()
  }
}

describe('reprove re-verifies the retained snapshot read-only, never terminating anything', () => {
  it('preserves an identity-matched live descendant: no settle, zero signals, reap untouched', async () => {
    const fixture = endedFixture([DESCENDANT])
    // Captured while the root lived; the close then could not prove the still-live descendant.
    await fixture.capture()
    fixture.rootExited()
    fixture.closeState.proveTreeExited({ root: 'exited', tree: 'live' })
    expect(fixture.closeState.treeCloseUnproven).toBe(true)

    // The descendant is still running under the same identity: the observation reports 'live'.
    const reproveDeps = { readTable: scriptedFreshTable([[DESCENDANT]]), verifyMs: 250 }
    expect(await reproveRelayTreeExited(fixture.relay, reproveDeps)).toBe(false)
    expect(fixture.closeState.settled).toBe(false)
    expect(fixture.closeState.treeCloseUnproven).toBe(true)
    expect(fixture.reapSpy).not.toHaveBeenCalled()
    expect(sendDescendantSignal).not.toHaveBeenCalled()
  })

  it('stays unverifiable without containment proof, and settles only once containment is proven gone', async () => {
    const fixture = endedFixture([DESCENDANT])
    await fixture.capture()
    fixture.rootExited()
    fixture.closeState.proveTreeExited({ root: 'exited', tree: 'live' })

    expect(
      await reproveRelayTreeExited(fixture.relay, {
        readTable: scriptedFreshTable([[], []]),
        verifyMs: 2_000
      })
    ).toBe(false)
    expect(fixture.closeState.settled).toBe(false)

    const reproveDeps = {
      readTable: scriptedFreshTable([[], []]),
      verifyMs: 2_000,
      verifyContainmentGone: () => true
    }
    expect(await reproveRelayTreeExited(fixture.relay, reproveDeps)).toBe(true)
    expect(fixture.closeState.settled).toBe(true)
    expect(fixture.reapSpy).not.toHaveBeenCalled()
    expect(sendDescendantSignal).not.toHaveBeenCalled()
  })

  it('preserves a live child forked by a captured descendant', async () => {
    const fixture = endedFixture([DESCENDANT])
    await fixture.capture()
    fixture.rootExited()
    fixture.closeState.proveTreeExited({ root: 'exited', tree: 'live' })

    const forked: ProcessTableRow = {
      pid: DESCENDANT_PID + 1,
      ppid: DESCENDANT_PID,
      pgid: ROOT_PID,
      startedAt: 'grandchild-start'
    }
    expect(
      await reproveRelayTreeExited(fixture.relay, {
        readTable: scriptedFreshTable([[{ ...DESCENDANT, zombie: true }, forked]]),
        verifyMs: 250,
        verifyContainmentGone: () => true
      })
    ).toBe(false)
    expect(fixture.closeState.settled).toBe(false)
    expect(fixture.reapSpy).not.toHaveBeenCalled()
    expect(sendDescendantSignal).not.toHaveBeenCalled()
  })

  it('stays retryable while reads keep failing, and sends no compensating signal', async () => {
    const fixture = endedFixture([DESCENDANT])
    await fixture.capture()
    fixture.rootExited()
    fixture.closeState.proveTreeExited({ root: 'exited', tree: 'live' })

    const reproveDeps = {
      readTable: Object.assign(
        async () => {
          throw new Error('table gone')
        },
        {
          deadlineAllowanceMs: () => 0
        }
      ),
      verifyMs: 150
    }
    expect(await reproveRelayTreeExited(fixture.relay, reproveDeps)).toBe(false)
    expect(fixture.closeState.settled).toBe(false)
    expect(fixture.reapSpy).not.toHaveBeenCalled()
    expect(sendDescendantSignal).not.toHaveBeenCalled()
  })

  it('treats duplicate rows for a snapshot PID as proof of nothing', async () => {
    const fixture = endedFixture([DESCENDANT])
    await fixture.capture()
    fixture.rootExited()
    fixture.closeState.proveTreeExited({ root: 'exited', tree: 'live' })

    const reused: ProcessTableRow = { ...DESCENDANT, startedAt: 'reused-start' }
    const reproveDeps = {
      readTable: scriptedFreshTable([
        [DESCENDANT, reused],
        [DESCENDANT, reused]
      ]),
      verifyMs: 150
    }
    expect(await reproveRelayTreeExited(fixture.relay, reproveDeps)).toBe(false)
    expect(fixture.closeState.settled).toBe(false)
    expect(fixture.reapSpy).not.toHaveBeenCalled()
    expect(sendDescendantSignal).not.toHaveBeenCalled()
  })

  it('never counts a PID-reused row as the original descendant, and exits only via fresh absences', async () => {
    const fixture = endedFixture([DESCENDANT])
    await fixture.capture()
    fixture.rootExited()
    fixture.closeState.proveTreeExited({ root: 'exited', tree: 'live' })

    // Same PID, different start identity: the identity filter excludes it, so the original is
    // absent — and the reused row itself never proves liveness. Fail-closed phase: after that one
    // absence the table goes unreadable, so no second fresh absence can be collected and the
    // close stays retryable. The healthy phase settles only via the shared two-fresh-absence rule.
    const reused: ProcessTableRow = { ...DESCENDANT, startedAt: 'reused-start' }
    let call = 0
    const flakyTable = Object.assign(
      async (): Promise<ProcessTableCapture> => {
        call += 1
        if (call === 1) {
          return { rows: [reused], capturedAtMs: 1_100 }
        }
        throw new Error('table gone')
      },
      { deadlineAllowanceMs: () => 0 }
    )
    expect(
      await reproveRelayTreeExited(fixture.relay, { readTable: flakyTable, verifyMs: 150 })
    ).toBe(false)
    expect(fixture.closeState.settled).toBe(false)
    expect(sendDescendantSignal).not.toHaveBeenCalled()

    const settledDeps = {
      readTable: scriptedFreshTable([[reused], []]),
      verifyMs: 2_000,
      verifyContainmentGone: () => true
    }
    expect(await reproveRelayTreeExited(fixture.relay, settledDeps)).toBe(true)
    expect(fixture.closeState.settled).toBe(true)
    expect(fixture.reapSpy).not.toHaveBeenCalled()
    expect(sendDescendantSignal).not.toHaveBeenCalled()
  })

  it('keeps a Windows relay listed honestly: no snapshot exists and no tree is addressable', async () => {
    // Windows never snapshots; the held root is gone, so a read-only walk is impossible and a
    // taskkill would be exactly the kill reprove must never send. Unknown stays unknown.
    const fixture = endedFixture([DESCENDANT], 'win32')
    fixture.rootExited()
    await fixture.capture()
    fixture.closeState.proveTreeExited({ root: 'exited', tree: 'live' })
    expect(fixture.closeState.treeCloseUnproven).toBe(true)
    const reproveDeps = { readTable: scriptedFreshTable([[]]), verifyMs: 150 }
    expect(await reproveRelayTreeExited(fixture.relay, reproveDeps)).toBe(false)
    expect(fixture.closeState.treeCloseUnproven).toBe(true)
    expect(fixture.reapSpy).not.toHaveBeenCalled()
    expect(sendDescendantSignal).not.toHaveBeenCalled()
  })

  it('never settles where no snapshot survived the root exit', async () => {
    const fixture = endedFixture([DESCENDANT])
    fixture.rootExited()
    await fixture.capture() // The root already exited: a missing snapshot is final.
    const reproveDeps = { readTable: scriptedFreshTable([[]]), verifyMs: 150 }
    expect(await reproveRelayTreeExited(fixture.relay, reproveDeps)).toBe(false)
    expect(fixture.reapSpy).not.toHaveBeenCalled()
    expect(sendDescendantSignal).not.toHaveBeenCalled()
  })
})
