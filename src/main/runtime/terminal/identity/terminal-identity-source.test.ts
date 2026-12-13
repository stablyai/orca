import { describe, expect, it } from 'vitest'
import type { RuntimeSyncedTab } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { EMPTY_TAIL_LINE_RING, EMPTY_TRANSCRIPT_LINE_RING } from '../output/tail/terminal-line-ring'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { TerminalIdentitySource } from './terminal-identity-source'

function makeTab(id: string, title: string | null, leafId = 'leaf-1'): RuntimeSyncedTab {
  return {
    tabId: id,
    worktreeId: `repo::/${id}`,
    title,
    activeLeafId: leafId,
    layout: {
      type: 'split',
      direction: 'horizontal',
      ratio: 0.5,
      first: { type: 'leaf', leafId },
      second: { type: 'leaf', leafId: `${leafId}-b` }
    }
  }
}

describe('TerminalIdentitySource', () => {
  it('skips cloning and revision bumps in replaceTabs when tabs are unchanged and reuses unchanged entries on partial updates', () => {
    let retireCalls = 0
    const source = new TerminalIdentitySource(() => {
      retireCalls++
    })

    const tabA = makeTab('tab-a', 'Shell A')
    const tabB = makeTab('tab-b', 'Shell B')
    source.replaceTabs([tabA, tabB])
    const tabsAfterFirst = source.tabs
    const revAfterFirst = source.revision
    const storedA = source.tabs.get('tab-a')
    const storedB = source.tabs.get('tab-b')
    expect(retireCalls).toBe(1)

    // Identical structural replacement keeps the Map reference, revision, and retire count unchanged.
    source.replaceTabs([makeTab('tab-a', 'Shell A'), makeTab('tab-b', 'Shell B')])
    expect(source.tabs).toBe(tabsAfterFirst)
    expect(source.revision).toBe(revAfterFirst)
    expect(retireCalls).toBe(1)

    // Partial update clones only the changed tab and preserves the unchanged tab object.
    const nextB = makeTab('tab-b', 'Shell B updated')
    source.replaceTabs([makeTab('tab-a', 'Shell A'), nextB])
    expect(source.tabs).not.toBe(tabsAfterFirst)
    expect(source.revision).toBe(revAfterFirst + 1)
    expect(source.tabs.get('tab-a')).toBe(storedA)
    expect(source.tabs.get('tab-b')).not.toBe(storedB)
    expect(source.tabs.get('tab-b')?.title).toBe('Shell B updated')

    // Mutating caller input after replaceTabs does not mutate stored layout.
    nextB.title = 'mutated-by-caller'
    expect(source.tabs.get('tab-b')?.title).toBe('Shell B updated')
  })

  it('bumps revision on setPtyLaunchIdentity only when launchToken or launchIncarnationId changes', () => {
    const source = new TerminalIdentitySource(() => {})
    const pty = source.createPty({
      ptyId: 'pty-1',
      incarnationId: 'inc-1',
      worktreeId: 'repo::/wt-1',
      connectionId: null,
      runtimeSessionOwned: false,
      isWsl: null,
      wslDistro: null,
      launchConfig: null,
      launchToken: null,
      launchIncarnationId: null,
      launchAgent: null,
      launchCommandAgent: null,
      agentSessionOwners: [],
      foregroundAgent: null,
      connected: true,
      disconnectedAt: null,
      lastExitCode: null,
      lastExitCause: null,
      lastAgentStatus: null,
      lastAgentStatusObservedLive: false,
      lastAgentStatusStartedAtEpochMs: null,
      lastAgentStatusRichInvalidatedAtEpochMs: null,
      lastOscTitle: null,
      lastOscTitleAt: null,
      lastOscTitleEpochMs: null,
      managementTitle: null,
      managementTitleAt: null,
      controllerTitle: null,
      title: null,
      titleUpdatedAt: null,
      lastOutputAt: null,
      tailBuffer: EMPTY_TAIL_LINE_RING,
      tailTranscriptBuffer: EMPTY_TRANSCRIPT_LINE_RING,
      tailTranscriptChars: 0,
      tailPartialLine: '',
      tailPendingAnsi: '',
      tailRedrawCursor: null,
      tailTruncated: false,
      tailLinesTotal: 0,
      tailPreview: null,
      waitBlockedAt: null
    } satisfies RuntimePtyWorktreeRecord)

    const rev0 = source.revision
    source.setPtyLaunchIdentity(pty, null, null)
    expect(source.revision).toBe(rev0)

    source.setPtyLaunchIdentity(pty, 'tok-1', 'inc-1')
    expect(source.revision).toBe(rev0 + 1)
    expect(pty.launchToken).toBe('tok-1')
    expect(pty.launchIncarnationId).toBe('inc-1')

    source.setPtyLaunchIdentity(pty, 'tok-1', 'inc-1')
    expect(source.revision).toBe(rev0 + 1)

    source.setPtyLaunchIdentity(pty, null, null)
    expect(source.revision).toBe(rev0 + 2)
    expect(pty.launchToken).toBeNull()
    expect(pty.launchIncarnationId).toBeNull()

    // Unowned PTY records still receive launchToken/launchIncarnationId writes without bumping revision.
    const unowned: RuntimePtyWorktreeRecord = { ...pty, ptyId: 'pty-unowned' }
    const revBeforeUnowned = source.revision
    source.setPtyLaunchIdentity(unowned, 'tok-ext', 'inc-ext')
    expect(unowned.launchToken).toBe('tok-ext')
    expect(unowned.launchIncarnationId).toBe('inc-ext')
    expect(source.revision).toBe(revBeforeUnowned)
  })
})
