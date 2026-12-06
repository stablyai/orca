import { describe, expect, it } from 'vitest'
import type { RuntimeMobileSessionTerminalClientTab } from '../../../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsResult } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { classifyMirrorRestoredTerminal } from './mirror-restored-terminal-verdict'

function terminal(
  parentTabId: string,
  leafId: string,
  ready = true
): RuntimeMobileSessionTerminalClientTab {
  const surface = {
    type: 'terminal' as const,
    id: `${parentTabId}:${leafId}`,
    title: 'Terminal',
    parentTabId,
    leafId,
    isActive: false
  }
  return ready
    ? { ...surface, status: 'ready', terminal: `term_${leafId}` }
    : { ...surface, status: 'pending-handle', terminal: null }
}

function frame(
  tabs: RuntimeMobileSessionTerminalClientTab[],
  publication: Partial<
    Pick<
      RuntimeMobileSessionTabsResult,
      'publicationEpoch' | 'snapshotVersion' | 'retiredTerminalSurfaces'
    >
  > = {}
): RuntimeMobileSessionTabsResult {
  return {
    worktree: 'repo::/w',
    publicationEpoch: 'headless-hydrated:e1',
    snapshotVersion: 3,
    activeGroupId: null,
    activeTabId: null,
    activeTabType: null,
    tabs,
    ...publication
  }
}

const unaffirmed = [
  { publicationEpoch: 'none' },
  { publicationEpoch: 'none:client-navigation' },
  { publicationEpoch: 'empty:4', snapshotVersion: 0 }
]

// Dropping a restored tab or pane loses the user's terminal; only an affirmative, current host frame may do it.
describe('classifyMirrorRestoredTerminal', () => {
  it('keeps a tab while the host lists any of its surfaces, ending only an affirmatively missing restored leaf', () => {
    const recovering = frame([terminal('tab', 'left'), terminal('tab', 'right', false)])
    expect(classifyMirrorRestoredTerminal(recovering, 'tab', 'right')).toBe('present')
    const oneLeafRetired = frame([terminal('tab', 'left')])
    expect(classifyMirrorRestoredTerminal(oneLeafRetired, 'tab', 'left')).toBe('present')
    expect(classifyMirrorRestoredTerminal(oneLeafRetired, 'tab', 'right')).toBe('leaf-gone')
    expect(classifyMirrorRestoredTerminal(oneLeafRetired, 'tab')).toBe('present')
    for (const publication of unaffirmed) {
      const listed = frame([terminal('tab', 'left')], publication)
      expect(classifyMirrorRestoredTerminal(listed, 'tab', 'right')).toBe('present')
    }
  })

  it('never drops on unpublished or synthesized frames', () => {
    for (const publication of unaffirmed) {
      expect(classifyMirrorRestoredTerminal(frame([], publication), 'gone', undefined)).toBe(
        'unknown'
      )
    }
  })

  it('drops a tab only when a current published frame omits it', () => {
    expect(classifyMirrorRestoredTerminal(frame([terminal('live', 'a')]), 'gone')).toBe('absent')
    const proved = frame([], {
      retiredTerminalSurfaces: [{ parentTabId: 'gone', leafId: 'a', ptyId: 'p', terminal: 't' }]
    })
    expect(classifyMirrorRestoredTerminal(proved, 'gone', 'a')).toBe('retired')
  })
})
