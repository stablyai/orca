import { describe, expect, it } from 'vitest'
import { confirmAskingAgent } from './asking-agent-confirmation'

const PANE = 'tab_a:11111111-1111-4111-8111-111111111111'
const PROCESS = 'pty_a:inc_1'
const LAUNCH = 'hash_of_first_agent'

type Pty = {
  processIncarnation: string
  launchTokenHash: string | null
  restored?: boolean
  receiptForOtherPane?: boolean
  committedHash?: string
  heldHash?: string
  ssh?: boolean
}

const AGENT_PROCESS = { pid: 200, start: 'Mon Dec 28 10:00:00 2026', agent: 'claude' } as const

function confirm(
  pty: Pty | null,
  launchTokenHash: string | null = LAUNCH,
  process: typeof AGENT_PROCESS | null = null
): string | null {
  return confirmAskingAgent(
    {
      handleForPane: () => (pty ? 'term_1' : null),
      terminalOf: () =>
        pty && {
          runtimeId: 'rt',
          terminalHandle: 'term_1',
          ptyId: 'pty_a',
          worktreeId: 'wt_1',
          processIncarnation: pty.processIncarnation,
          paneKey: PANE,
          launchTokenHash: pty.launchTokenHash,
          hostScope: pty.ssh ? { kind: 'ssh', targetId: 'box' } : { kind: 'local', hostId: 'local' }
        },
      heldLaunchTokenHash: () => pty?.heldHash ?? null,
      hostScopesEqual: () => true,
      restoredReceipt: () =>
        pty?.restored
          ? {
              ptyId: 'pty_a',
              worktreeId: 'wt_1',
              terminalHandle: 'term_1',
              paneKey: pty.receiptForOtherPane
                ? 'tab_b:22222222-2222-4222-8222-222222222222'
                : PANE,
              processIncarnation: pty.processIncarnation,
              hostScope: { kind: 'local', hostId: 'local' }
            }
          : undefined,
      attest: (candidate) =>
        pty?.committedHash === candidate.launchTokenHash ? { paneKey: candidate.paneKey } : null
    },
    PANE,
    { processIncarnation: PROCESS, launchTokenHash, process }
  )
}

describe('the agent that asked, still running in its pane', () => {
  it('is the same agent while this runtime holds the launch it proved', () => {
    expect(confirm({ processIncarnation: PROCESS, launchTokenHash: LAUNCH })).toBe('term_1')
  })

  it('is not an agent started in the same terminal after the first one ended', () => {
    // Same PTY process, so the process alone matches; the first agent's launch is gone and left no receipt.
    expect(confirm({ processIncarnation: PROCESS, launchTokenHash: null })).toBe(null)
    expect(confirm({ processIncarnation: PROCESS, launchTokenHash: 'hash_of_second_agent' })).toBe(
      null
    )
  })

  it('is not a replaced or exited process', () => {
    expect(confirm({ processIncarnation: 'pty_a:inc_2', launchTokenHash: LAUNCH })).toBe(null)
    expect(confirm(null)).toBe(null)
  })

  it('stays the same agent across an Orca restart that left no launch token, by its hook commitment', () => {
    const reattached = { processIncarnation: PROCESS, launchTokenHash: null, restored: true }
    expect(confirm({ ...reattached, committedHash: LAUNCH })).toBe('term_1')
    expect(confirm({ ...reattached, committedHash: 'hash_of_second_agent' })).toBe(null)
    expect(confirm({ ...reattached, committedHash: LAUNCH, receiptForOtherPane: true })).toBe(null)
  })

  it('stays the same agent across a restart by the launch main holds again, with no hook commitment', () => {
    // A dev build relaunched from another folder reads another hook-server save, so nothing is committed.
    const reattached = { processIncarnation: PROCESS, launchTokenHash: null, restored: true }
    expect(confirm({ ...reattached, heldHash: LAUNCH })).toBe('term_1')
    expect(confirm({ ...reattached, heldHash: 'hash_of_second_agent' })).toBe(null)
    expect(confirm({ ...reattached, heldHash: LAUNCH, processIncarnation: 'pty_a:inc_2' })).toBe(
      null
    )
    expect(confirm({ ...reattached, heldHash: LAUNCH, ssh: true })).toBe(null)
  })

  it('never confirms by the terminal process alone: a shell outlives its agent', () => {
    expect(confirm({ processIncarnation: PROCESS, launchTokenHash: null }, null)).toBe(null)
    expect(
      confirm({ processIncarnation: 'pty_a:inc_2', launchTokenHash: null }, null, AGENT_PROCESS)
    ).toBe(null)
    expect(
      confirm({ processIncarnation: PROCESS, launchTokenHash: null }, null, AGENT_PROCESS)
    ).toBe('term_1')
  })
})
