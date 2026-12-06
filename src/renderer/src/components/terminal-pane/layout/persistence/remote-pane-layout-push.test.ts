import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  notePendingPaneTitleRename,
  withPendingPaneTitleRenames
} from '@/runtime/web-session-tabs-sync/naming/pending-pane-title-renames'
import { createRemotePaneLayoutPusher } from './remote-pane-layout-push'

const host = vi.hoisted(
  (): {
    gate: Promise<'confirmed' | 'gone' | 'released'> | null
    update: (args: { renamedLeafIds?: string[] }) => Promise<boolean>
  } => ({ gate: null, update: async () => true })
)
const update = vi.fn((args: { renamedLeafIds?: string[] }) => host.update(args))
vi.mock('@/runtime/hosted-terminals/actions/web-runtime-pane-layout-update', () => ({
  mirrorRestoredLayoutPushGate: () => host.gate,
  updateWebRuntimePaneLayout: (args: { renamedLeafIds?: string[] }) => update(args)
}))

const layout = {
  root: { type: 'leaf' as const, leafId: 'leaf-a' },
  activeLeafId: 'leaf-a',
  expandedLeafId: null,
  ptyIdsByLeafId: { 'leaf-a': 'remote:term_a' },
  titlesByLeafId: { 'leaf-a': 'Renamed' }
}

// A rename made while the host has not yet confirmed a restored tab must still reach the host, without another edit.
describe('remote pane layout push for a mirror-restored tab', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    update.mockClear()
  })

  it('sends the held rename once the host confirms the tab, even after the hold would have expired', async () => {
    let confirmHost: (outcome: 'confirmed') => void = () => {}
    host.gate = new Promise((resolve) => {
      confirmHost = resolve
    })
    notePendingPaneTitleRename({
      leafId: 'leaf-a',
      title: 'Renamed',
      layout: { ...layout, titlesByLeafId: { 'leaf-a': 'Terminal' } }
    })
    const pusher = createRemotePaneLayoutPusher()
    pusher.push({ worktreeId: 'repo::/w', tabId: 'web-terminal-a', layout })
    expect(update).not.toHaveBeenCalled()
    vi.advanceTimersByTime(60_000)
    // A host snapshot still carrying the old name must not discard the undelivered rename.
    expect(withPendingPaneTitleRenames({ 'leaf-a': 'Terminal' }, ['leaf-a'])).toEqual({
      'leaf-a': 'Renamed'
    })
    host.gate = null
    confirmHost('confirmed')
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    expect(update.mock.calls[0][0].renamedLeafIds).toEqual(['leaf-a'])
  })
})
