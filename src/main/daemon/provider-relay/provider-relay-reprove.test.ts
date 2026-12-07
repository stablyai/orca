/**
 * A2 reprove transition through the production reaper: after the root's exit only the reaper's
 * own reap advances treeVerdict from the retained snapshot, so reprove settles an ended relay
 * exactly when that ladder reaches 'exited'. Faked verdicts never touch treeVerdict here: the
 * reaper is the real createClaudeChildTreeReaper and the close state is the real
 * ProviderRelayCloseState; only what a fresh table read reports for one reap attempt is scripted.
 */
import { describe, expect, it } from 'vitest'
import type { ProviderChild } from '../../provider-process/provider-child'
import type { DescendantTreeVerdict } from '../../pty/process-retirement/pty-descendant-exit-verification'
import type { ProcessTableRow } from '../../pty/process-retirement/pty-process-table-parser'
import { createClaudeChildTreeReaper } from '../../claude/child-process/claude-agent-sdk-exit-proof'
import { ProviderRelayCloseState } from './provider-relay-close-state'
import type { ProviderRelay } from './provider-relay'
import { reproveRelayTreeExited } from './provider-relay-reprove'

type ReapableChild = Pick<ProviderChild, 'pid' | 'kill' | 'leaderExited'>

const DESCENDANT: ProcessTableRow = {
  pid: 43_000,
  ppid: 42_990,
  pgid: 42_990,
  startedAt: 'child-start'
}

/** The real reaper, scripted only on what the process table says at each capture/read. */
function scriptedReaper(reads: {
  descendants: ProcessTableRow[]
  /** Fresh table read for the retained snapshot: what the read now proves. */
  tableVerdict: () => DescendantTreeVerdict
}): { reaper: ReturnType<typeof createClaudeChildTreeReaper>; rootExited: () => void } {
  let exited = false
  const child: ReapableChild = { pid: 42_990, kill: () => {}, leaderExited: false }
  const reaper = createClaudeChildTreeReaper(child, {
    site: 'reprove-transition',
    platform: 'linux',
    exited: () => exited,
    captureDescendants: async () => ({
      root: { pid: 42_990, startedAt: 'root-start' },
      rootPgid: 42_990,
      descendants: reads.descendants,
      capturedAtMs: 1
    }),
    // The production verification of the retained snapshot against a fresh table.
    terminateDescendants: async () => reads.tableVerdict()
  })
  return { reaper, rootExited: () => (exited = true) }
}

function endedRelay(reaper: ReturnType<typeof createClaudeChildTreeReaper>): {
  relay: ProviderRelay
  closeState: ProviderRelayCloseState
} {
  const closeState = new ProviderRelayCloseState()
  const relay = {
    live: false,
    disposed: false,
    attachment: null,
    options: { tree: reaper },
    closeState
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reprove reads only these ProviderRelay members.
  return { relay: relay as unknown as ProviderRelay, closeState }
}

describe('reprove settles an ended relay through the reaper verdict ladder', () => {
  it('advances an unproven close to exited once the table proves the retained descendants gone', async () => {
    let tableNow: DescendantTreeVerdict = 'live'
    const { reaper, rootExited } = scriptedReaper({
      descendants: [DESCENDANT],
      tableVerdict: () => tableNow
    })

    // Captured while the root lived; the close then can't prove the still-live descendant.
    await reaper.capture()
    rootExited()
    const { relay, closeState } = endedRelay(reaper)
    closeState.proveTreeExited({ root: 'exited', tree: 'live' })
    expect(closeState.treeCloseUnproven).toBe(true)

    // The descendant still runs: the recheck is honest, the relay stays unproven.
    expect(await reproveRelayTreeExited(relay)).toBe(false)
    expect(reaper.treeVerdict).toBe('live')
    expect(closeState.treeCloseUnproven).toBe(true)

    // The descendant exits on its own: the next recheck proves the tree and settles the close.
    tableNow = 'exited'
    expect(await reproveRelayTreeExited(relay)).toBe(true)
    expect(reaper.treeVerdict).toBe('exited')
    expect(closeState.settled).toBe(true)
  })

  it('never settles where no snapshot survived the root exit', async () => {
    const { reaper, rootExited } = scriptedReaper({
      descendants: [DESCENDANT],
      tableVerdict: () => 'exited'
    })
    rootExited()
    await reaper.capture() // The root already exited: a missing snapshot is final.
    const { relay } = endedRelay(reaper)
    // No retained evidence, a fresh walk is impossible: the close stays retryable, not guessed.
    expect(await reproveRelayTreeExited(relay)).toBe(false)
    expect(reaper.treeVerdict).toBe('unverifiable')
  })
})
