import { describe, expect, it, vi } from 'vitest'
import type { FileOpenFailure } from './files/terminal-file-open-failure'

const { openDetectedFilePath, showFileLinkOpenFailureToast } = vi.hoisted(() => ({
  openDetectedFilePath: vi.fn(),
  showFileLinkOpenFailureToast: vi.fn()
}))

vi.mock('./files/terminal-file-open-routing', () => ({ openDetectedFilePath }))
vi.mock('@/lib/files/open/file-link-open-failure-toast', () => ({
  showFileLinkOpenFailureToast
}))

import { installTerminalPaneLinkHandling, type PaneLinkContext } from './terminal-pane-pane-links'

function installPane(): PaneLinkContext['pane'] {
  const disposable = { dispose: () => {} }
  const pane = {
    id: 7,
    terminal: {
      options: {},
      registerLinkProvider: () => disposable,
      onSelectionChange: () => disposable,
      clearSelection: () => {}
    },
    linkTooltip: { style: {} }
  }
  const refs = new Proxy({}, { get: () => ({ current: new Map() }) })
  installTerminalPaneLinkHandling({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: OSC 8 activation reads only the terminal members faked above.
    pane: pane as unknown as PaneLinkContext['pane'],
    managerRef: { current: null },
    settingsRef: { current: null },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every ref the installer writes is a fresh Map ref.
    refs: refs as PaneLinkContext['refs'],
    linkDeps: {
      worktreeId: 'wt-1',
      worktreePath: '/srv/project',
      startupCwd: '/srv/project',
      managerRef: { current: null },
      linkProviderDisposablesRef: { current: new Map() },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: OSC 8 activation never stats through the cache.
      pathExistsCache: {} as PaneLinkContext['linkDeps']['pathExistsCache'],
      getRuntimeEnvironmentIdForPane: () => 'env-1',
      getRuntimeTerminalHandleForPane: (paneId) => `handle-${paneId}`
    },
    fileOpenLinkHint: '',
    requestOpenLinksInAppPreference: () => null,
    getHttpLinkSourceOwnerForPane: () => ({ kind: 'runtime', runtimeEnvironmentId: 'env-1' }),
    getHttpLinkActionDestinations: () => ({ primary: 'orca' }),
    getLinkActionContext: () => null,
    getPaneLinkCwd: () => '/srv/project',
    getUrlOpenLinkHint: () => '',
    onShowSessionRestoredBanner: () => {},
    ptyStartup: undefined
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake pane above is the installed pane.
  return pane as unknown as PaneLinkContext['pane']
}

describe('installTerminalPaneLinkHandling OSC 8 file links', () => {
  it('opens with the pane terminal handle and reports a failed open', () => {
    const pane = installPane()
    const click = { metaKey: true, ctrlKey: true, button: 0, preventDefault: () => {} }

    pane.terminal.options.linkHandler?.activate(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: link routing reads only these MouseEvent fields.
      click as unknown as MouseEvent,
      'file:///srv/project/out/report.md',
      { start: { x: 1, y: 1 }, end: { x: 9, y: 1 } }
    )

    expect(openDetectedFilePath).toHaveBeenCalledWith(
      '/srv/project/out/report.md',
      null,
      null,
      expect.objectContaining({ terminalHandle: 'handle-7' })
    )
    const failure: FileOpenFailure = { verdict: 'missing', error: new Error('ENOENT') }
    openDetectedFilePath.mock.calls[0][3].onOpenFailure(failure)
    expect(showFileLinkOpenFailureToast).toHaveBeenCalledWith('/srv/project/out/report.md', failure)
  })
})
