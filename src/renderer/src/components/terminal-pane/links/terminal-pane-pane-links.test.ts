import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileOpenFailure } from './files/terminal-file-open-failure'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'

const { openDetectedFilePath, showFileLinkOpenFailureToast } = vi.hoisted(() => ({
  openDetectedFilePath: vi.fn(),
  showFileLinkOpenFailureToast: vi.fn()
}))

vi.mock('./files/terminal-file-open-routing', () => ({ openDetectedFilePath }))
vi.mock('@/lib/files/open/file-link-open-failure-toast', () => ({
  showFileLinkOpenFailureToast
}))

import { installTerminalPaneLinkHandling, type PaneLinkContext } from './terminal-pane-pane-links'
import type { TerminalLinkActionContext } from './terminal-link-action-request'

function installPane(
  worktreeId = 'wt-1',
  runtimeEnvironmentId: string | null = 'env-1',
  linkActionContext: TerminalLinkActionContext | null = null
): PaneLinkContext['pane'] {
  const disposable = { dispose: () => {} }
  const pane = {
    id: 7,
    terminal: {
      options: {},
      registerLinkProvider: () => disposable,
      onSelectionChange: () => disposable,
      clearSelection: vi.fn()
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
      worktreeId,
      worktreePath: '/srv/project',
      startupCwd: '/srv/project',
      managerRef: { current: null },
      linkProviderDisposablesRef: { current: new Map() },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: OSC 8 activation never stats through the cache.
      pathExistsCache: {} as PaneLinkContext['linkDeps']['pathExistsCache'],
      getRuntimeEnvironmentIdForPane: () => runtimeEnvironmentId,
      getRuntimeTerminalHandleForPane: (paneId) => `handle-${paneId}`
    },
    fileOpenLinkHint: '',
    requestOpenLinksInAppPreference: () => null,
    getHttpLinkSourceOwnerForPane: () => ({ kind: 'runtime', runtimeEnvironmentId: 'env-1' }),
    getHttpLinkActionDestinations: () => ({ primary: 'orca' }),
    getLinkActionContext: () => linkActionContext,
    getPaneLinkCwd: () => '/srv/project',
    getUrlOpenLinkHint: () => '',
    onShowSessionRestoredBanner: () => {},
    ptyStartup: undefined
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake pane above is the installed pane.
  return pane as unknown as PaneLinkContext['pane']
}

type LinkClick = Pick<MouseEvent, 'metaKey' | 'ctrlKey' | 'button' | 'preventDefault'>

const range = { start: { x: 1, y: 1 }, end: { x: 9, y: 1 } }
const cmdClick: LinkClick = { metaKey: true, ctrlKey: true, button: 0, preventDefault: () => {} }
const plainClick: LinkClick = {
  metaKey: false,
  ctrlKey: false,
  button: 0,
  preventDefault: () => {}
}
const middleClick: LinkClick = { ...plainClick, button: 1 }

function activate(pane: PaneLinkContext['pane'], uri: string, event: LinkClick = cmdClick): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: link routing reads only these MouseEvent fields.
  pane.terminal.options.linkHandler?.activate(event as MouseEvent, uri, range)
}

/** xterm hovers a link before it can activate it; the hostname read lands before the click. */
async function hover(pane: PaneLinkContext['pane'], uri: string): Promise<void> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hover reads no MouseEvent fields.
  pane.terminal.options.linkHandler?.hover?.({} as MouseEvent, uri, range)
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function actionContext(): TerminalLinkActionContext {
  return {
    paneId: 7,
    pointerGesture: { canRequestAction: () => true, dispose: () => {} },
    claimPtyMouse: () => true,
    request: vi.fn(),
    focusTerminal: () => {},
    plainClickBehavior: 'actions',
    middleClickBehavior: 'open',
    sourceOwner: { kind: 'local' }
  }
}

describe('installTerminalPaneLinkHandling OSC 8 file links', () => {
  // The hostname cache is module state shared by these tests; each one hovers before it clicks.
  const getLocalHostname = vi.fn<() => Promise<string>>()
  beforeEach(() => {
    openDetectedFilePath.mockClear()
    getLocalHostname.mockReset().mockResolvedValue('Dev-Mac.local')
    vi.stubGlobal('window', { api: { app: { getLocalHostname } } })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('opens a file URL that names this machine from a local terminal', async () => {
    const pane = installPane(FLOATING_TERMINAL_WORKTREE_ID, null)
    await hover(pane, 'file://Dev-Mac.local/tmp/a.txt')
    activate(pane, 'file://Dev-Mac.local/tmp/a.txt')

    expect(openDetectedFilePath).toHaveBeenCalledWith('/tmp/a.txt', null, null, expect.anything())
  })

  it('offers actions on a plain click and opens on a middle click within the gesture', async () => {
    const context = actionContext()
    const pane = installPane(FLOATING_TERMINAL_WORKTREE_ID, null, context)
    await hover(pane, 'file://Dev-Mac.local/tmp/a.txt')

    activate(pane, 'file://Dev-Mac.local/tmp/a.txt', plainClick)
    expect(context.request).toHaveBeenCalledWith(
      expect.objectContaining({ copyValue: '/tmp/a.txt' })
    )

    activate(pane, 'file://Dev-Mac.local/tmp/a.txt', middleClick)
    expect(openDetectedFilePath).toHaveBeenCalledWith('/tmp/a.txt', null, null, expect.anything())
  })

  it('follows a rename of this machine on the next hover', async () => {
    const pane = installPane(FLOATING_TERMINAL_WORKTREE_ID, null)
    await hover(pane, 'file://Dev-Mac.local/tmp/old.txt')
    activate(pane, 'file://Dev-Mac.local/tmp/old.txt')
    expect(openDetectedFilePath).toHaveBeenCalledWith('/tmp/old.txt', null, null, expect.anything())

    openDetectedFilePath.mockClear()
    getLocalHostname.mockResolvedValue('Renamed-Mac.local')
    await hover(pane, 'file://Renamed-Mac.local/tmp/new.txt')
    activate(pane, 'file://Dev-Mac.local/tmp/old.txt')
    activate(pane, 'file://Renamed-Mac.local/tmp/new.txt')

    expect(openDetectedFilePath).toHaveBeenCalledTimes(1)
    expect(openDetectedFilePath).toHaveBeenCalledWith('/tmp/new.txt', null, null, expect.anything())
  })

  it('leaves a click on another host unhandled so the selection survives', async () => {
    const pane = installPane(FLOATING_TERMINAL_WORKTREE_ID, null, actionContext())
    await hover(pane, 'file://other-mac.local/tmp/a.txt')

    activate(pane, 'file://other-mac.local/tmp/a.txt', plainClick)

    expect(pane.terminal.clearSelection).not.toHaveBeenCalled()
    expect(openDetectedFilePath).not.toHaveBeenCalled()
  })

  it('keeps reading this PC in a native Windows file URL as its own SMB share', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Windows' })
    const pane = installPane(FLOATING_TERMINAL_WORKTREE_ID, null)
    await hover(pane, 'file://Dev-Mac.local/share/a.txt')
    activate(pane, 'file://Dev-Mac.local/share/a.txt')

    expect(openDetectedFilePath).not.toHaveBeenCalled()
  })

  it('keeps blocking a file URL with a hostname from a runtime terminal', async () => {
    const pane = installPane()
    await hover(pane, 'file://Dev-Mac.local/tmp/a.txt')
    activate(pane, 'file://Dev-Mac.local/tmp/a.txt')

    expect(openDetectedFilePath).not.toHaveBeenCalled()
  })

  it('opens with the pane terminal handle and reports a failed open', () => {
    activate(installPane(), 'file:///srv/project/out/report.md')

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
