// @vitest-environment happy-dom
import { setImmediate } from 'node:timers/promises'
import { Terminal } from '@xterm/headless'
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { nativeChatLinkActions } from '@/components/native-chat/links/actions/native-chat-link-target-actions'
import { useNativeChatExplicitFileOpener } from '@/components/native-chat/links/actions/use-native-chat-file-link-click'
import { showFileLinkOpenFailureToast } from '@/lib/files/open/file-link-open-failure-toast'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { makePendingWorktreeCreation } from '@/lib/workspace/creation/pending-worktree-creation.test-fixture'
import { selectRightSidebarOwnerId } from '@/lib/workspace/creation/worktree-creation-surface-state'
import { defaultFileSearchState } from '@/store/slices/editor/search/file-search-state'
import { markHydratedBrowserPageHandles } from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { beginPendingTab } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { worktreeWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import {
  makeGroup,
  makeRepo,
  makeTerminalTab,
  makeUnifiedTab
} from '../../../worktree-jump/worktree-jump-palette-test-fixtures'
import { openTerminalFilePath } from './terminal-file-open-request'
import { handleTerminalFileLink } from './terminal-file-link-actions'
import type { TerminalLinkActionRequest } from '../terminal-link-action-request'
import { openFilePathLinkAtBufferPosition } from './terminal-file-link-hit-testing'
import { openHttpLinkAtBufferPosition } from '../http/terminal-url-link-hit-testing'
import { openForwardedUrlInSystemBrowser } from '@/lib/workspace-ports/forwarded-url-system-browser-open'
import type { PortForwardEntry } from '../../../../../../shared/remote-runtime/ssh/ssh-types'
import type { ForwardedUrlOpenResult } from '../../../../../../shared/workspace/ports/forwarded-url-open'
import {
  getTerminalPathExistsCacheKey,
  writeTerminalPathExistence,
  type TerminalPathExistsCache
} from './terminal-path-exists-cache'

const PRIOR_ROOT = '/repos/repo-1/prior'
const PRIOR = `repo-1::${PRIOR_ROOT}`
const SOURCE = 'repo-1::/repos/repo-1/source'
const SOURCE_ROOT = '/repos/repo-1/source'
const FILE = `${SOURCE_ROOT}/source.md`
const HTML = `${SOURCE_ROOT}/preview.html`
const TERMINAL_TAB = 'source-terminal'

function startCreation(creationId = 'c1'): void {
  useAppStore.setState((state) => ({
    activePendingCreationId: creationId,
    pendingWorktreeCreations: {
      ...state.pendingWorktreeCreations,
      [creationId]: makePendingWorktreeCreation({ creationId })
    }
  }))
}

function linkUiState() {
  const s = useAppStore.getState()
  return {
    activeView: s.activeView,
    worktree: s.activeWorktreeId,
    workspace: s.activeWorkspaceKey,
    host: s.activeWorkspaceExecutionHostId,
    creation: s.activePendingCreationId,
    entries: s.pendingWorktreeCreations,
    files: s.openFiles,
    editorFocus: s.pendingEditorFocusRequest,
    editorReveal: s.pendingEditorReveal,
    browsers: s.browserTabsByWorktree,
    groups: s.groupsByWorktree,
    tabs: s.unifiedTabsByWorktree,
    reveal: s.pendingExplorerReveal,
    sidebarOpen: s.rightSidebarOpen,
    sidebarRoute: s.rightSidebarRouteRequestId,
    explorerViews: s.rightSidebarExplorerViewByWorktree,
    searches: s.fileSearchStateByWorktree
  }
}

function prepareLocalOpen() {
  const statStarted = Promise.withResolvers<void>()
  const stat = Promise.withResolvers<{ size: number; isDirectory: boolean; mtime: number }>()
  const osStarted = Promise.withResolvers<void>()
  const os = Promise.withResolvers<boolean>()
  vi.stubGlobal('api', {
    fs: {
      stat: () => {
        statStarted.resolve()
        return stat.promise
      }
    },
    shell: {
      openFilePath: () => {
        osStarted.resolve()
        return os.promise
      }
    }
  })
  return { statStarted: statStarted.promise, stat, osStarted: osStarted.promise, os }
}

function openLink(
  path: string,
  options?: Partial<Parameters<typeof openTerminalFilePath>[3]>
): void {
  openTerminalFilePath(path, null, null, {
    worktreeId: SOURCE,
    worktreePath: SOURCE_ROOT,
    runtimeEnvironmentId: null,
    onOpenFailure: (failure) => showFileLinkOpenFailureToast(path, failure),
    ...options
  })
}

function seedSourceTerminal(): void {
  const group = makeGroup(SOURCE, [TERMINAL_TAB])
  useAppStore.setState({
    groupsByWorktree: { [SOURCE]: [group] },
    activeGroupIdByWorktree: { [SOURCE]: group.id },
    tabsByWorktree: { [SOURCE]: [makeTerminalTab(TERMINAL_TAB, SOURCE, 'Terminal')] },
    unifiedTabsByWorktree: {
      [SOURCE]: [makeUnifiedTab(TERMINAL_TAB, SOURCE, TERMINAL_TAB, 'Terminal')]
    }
  })
}

beforeEach(() => {
  useAppStore.setState(
    {
      ...useAppStore.getInitialState(),
      remoteBrowserPageHandlesByPageId: markHydratedBrowserPageHandles({})
    },
    true
  )
  const repo = makeRepo()
  useAppStore.setState({
    activeView: 'terminal',
    activeRepoId: repo.id,
    activeWorktreeId: PRIOR,
    activeWorkspaceKey: worktreeWorkspaceKey(PRIOR),
    activeWorkspaceExecutionHostId: 'local',
    worktreeCardProperties: [],
    rightSidebarOpen: true,
    repos: [repo],
    worktreesByRepo: {
      [repo.id]: [
        makeWorktree({ id: PRIOR, repoId: repo.id, path: '/repos/repo-1/prior', hostId: 'local' }),
        makeWorktree({ id: SOURCE, repoId: repo.id, path: SOURCE_ROOT, hostId: 'local' })
      ]
    },
    rightSidebarExplorerViewByWorktree: { [PRIOR]: 'search' },
    fileSearchStateByWorktree: { [PRIOR]: { ...defaultFileSearchState(), query: 'saved query' } }
  })
  vi.spyOn(toast, 'error').mockReturnValue(1)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('terminal web links across visible worktree creation', () => {
  const URL = 'https://example.invalid/preview'
  const settings = { ...getDefaultSettings('/home/fixture'), openLinksInApp: true }

  async function clickWebLink(
    url: string,
    options: Partial<Parameters<typeof openHttpLinkAtBufferPosition>[3]> = {}
  ): Promise<void> {
    const terminal = new Terminal({ cols: 80, rows: 4 })
    try {
      await new Promise<void>((resolve) => terminal.write(url, resolve))
      expect(
        openHttpLinkAtBufferPosition(terminal.buffer.active, { x: 2, y: 1 }, terminal.cols, {
          worktreeId: SOURCE,
          ...options
        })
      ).toBe(true)
    } finally {
      terminal.dispose()
    }
  }

  it.each(['pending', 'cancelled', 'ordinary', 'intentional'])(
    'opens only a current link after resolving the browser preference: %s',
    async (transition) => {
      const choice = Promise.withResolvers<boolean>()
      useAppStore.setState({ settings })
      seedSourceTerminal()
      if (transition === 'intentional') {
        startCreation()
      }
      await clickWebLink(URL, { requestOpenLinksInAppPreference: () => choice.promise })
      if (transition === 'pending' || transition === 'cancelled') {
        startCreation()
        if (transition === 'cancelled') {
          useAppStore.getState().removePendingWorktreeCreation('c1')
        }
      }
      const before = linkUiState()
      choice.resolve(true)
      await vi.dynamicImportSettled()
      await setImmediate()

      if (transition === 'ordinary' || transition === 'intentional') {
        expect(linkUiState()).toMatchObject({ worktree: SOURCE, creation: null })
        const [tab] = useAppStore.getState().browserTabsByWorktree[SOURCE]
        expect(useAppStore.getState().browserPagesByWorkspace[tab.id][0].url).toBe(URL)
        expect(linkUiState().entries).toBe(before.entries)
      } else {
        expect(linkUiState()).toEqual(before)
      }
      expect(toast.error).not.toHaveBeenCalled()
    }
  )

  it('checks creation again before selection and cleans up only the provisional browser tab', async () => {
    useAppStore.setState({ settings })
    seedSourceTerminal()
    const store = useAppStore.getState()
    const existing = store.createBrowserTab(SOURCE, 'https://example.invalid/existing', {
      activate: false
    })
    const drawn = Promise.withResolvers<{ tabId: string; settle: (id: string) => void }>()
    useAppStore.setState({
      createBrowserTab: (worktreeId, url, options) => {
        const created = store.createBrowserTab(worktreeId, url, options)
        const tabId = useAppStore
          .getState()
          .unifiedTabsByWorktree[worktreeId].find((tab) => tab.entityId === created.id)?.id
        if (!tabId) {
          throw new Error('The provisional browser tab did not draw')
        }
        drawn.resolve({
          tabId,
          settle: beginPendingTab(tabId, worktreeId, created.id, { kind: 'open' })
        })
        return created
      }
    })
    await clickWebLink(URL, { sourceTabId: TERMINAL_TAB, forceDestination: 'orca' })
    const { tabId, settle } = await drawn.promise
    startCreation()
    const before = linkUiState()
    settle(tabId)
    await setImmediate()

    expect(linkUiState()).toMatchObject({
      worktree: PRIOR,
      workspace: before.workspace,
      host: before.host,
      creation: 'c1',
      entries: before.entries,
      sidebarOpen: before.sidebarOpen,
      sidebarRoute: before.sidebarRoute,
      explorerViews: before.explorerViews,
      searches: before.searches
    })
    expect(useAppStore.getState().browserTabsByWorktree[SOURCE].map((tab) => tab.id)).toEqual([
      existing.id
    ])
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('drops localhost label routing that finishes after creation has already been cancelled', async () => {
    const registrationStarted = Promise.withResolvers<void>()
    const registration = Promise.withResolvers<{ url: string }>()
    vi.stubGlobal('api', {
      localhostWorktreeLabels: {
        register: () => {
          registrationStarted.resolve()
          return registration.promise
        }
      }
    })
    useAppStore.setState({
      settings: { ...settings, localhostWorktreeLabelsEnabled: true },
      workspacePortScansByKey: {
        'local:all': {
          platform: 'linux',
          scannedAt: 0,
          ports: [
            {
              id: 'preview-port',
              kind: 'workspace',
              protocol: 'http',
              port: 4173,
              bindHost: '127.0.0.1',
              connectHost: '127.0.0.1',
              owner: {
                repoId: 'repo-1',
                worktreeId: SOURCE,
                displayName: 'Source',
                path: SOURCE_ROOT,
                confidence: 'cwd'
              }
            }
          ]
        }
      }
    })
    await clickWebLink('http://localhost:4173/preview', { forceDestination: 'orca' })
    await registrationStarted.promise
    startCreation()
    useAppStore.getState().removePendingWorktreeCreation('c1')
    const before = linkUiState()
    registration.resolve({ url: 'http://source.localhost:4173/preview' })
    await vi.dynamicImportSettled()
    await setImmediate()

    expect(linkUiState()).toEqual(before)
    expect(toast.error).not.toHaveBeenCalled()
  })

  it.each(['pending', 'cancelled', 'ordinary'])(
    'reports the admitted system-browser rejection once: %s',
    async (transition) => {
      const launch = Promise.withResolvers<void>()
      const openUrl = vi.fn(() => launch.promise)
      vi.stubGlobal('api', { shell: { openUrl } })
      await clickWebLink(URL, { forceDestination: 'system' })
      expect(openUrl).toHaveBeenCalledExactlyOnceWith(URL)
      if (transition !== 'ordinary') {
        startCreation()
        if (transition === 'cancelled') {
          useAppStore.getState().removePendingWorktreeCreation('c1')
        }
      }
      const before = linkUiState()
      launch.reject(new Error('Test system launch failure'))
      await setImmediate()
      expect(linkUiState()).toEqual(before)
      expect(toast.error).toHaveBeenCalledTimes(1)
    }
  )

  it.each(['creation', 'newer link'])(
    'keeps base system-browser preference ordering: %s',
    async (event) => {
      const preference = Promise.withResolvers<boolean>()
      const openUrl = vi.fn(async () => {})
      vi.stubGlobal('api', { shell: { openUrl } })
      seedSourceTerminal()
      await clickWebLink(URL, {
        sourceTabId: TERMINAL_TAB,
        requestOpenLinksInAppPreference: () => preference.promise
      })
      if (event === 'creation') {
        startCreation()
      } else {
        await clickWebLink('https://example.invalid/newer', { forceDestination: 'system' })
      }
      const before = linkUiState()
      preference.resolve(false)
      await setImmediate()
      expect(linkUiState()).toEqual(before)
      expect(openUrl).toHaveBeenCalledExactlyOnceWith(
        event === 'creation' ? URL : 'https://example.invalid/newer'
      )
    }
  )

  it.each(['new pending', 'new cancelled', 'existing', 'ports', 'ensure failed', 'launch failed'])(
    'preserves the normal system-browser result and notice for a forward: %s',
    async (scenario) => {
      const targetId = 'test-ssh'
      const forward: PortForwardEntry = {
        id: 'test-forward',
        connectionId: targetId,
        localPort: 43173,
        remoteHost: 'localhost',
        remotePort: 4173
      }
      const ensureStarted = Promise.withResolvers<void>()
      const ensured = Promise.withResolvers<{ entry: PortForwardEntry; created: boolean }>()
      const launchStarted = Promise.withResolvers<void>()
      const launched = Promise.withResolvers<ForwardedUrlOpenResult>()
      const ensurePortForward = vi.fn(() => {
        ensureStarted.resolve()
        return ensured.promise
      })
      const openForwardedUrl = vi.fn(() => {
        launchStarted.resolve()
        return launched.promise
      })
      const success = vi.spyOn(toast, 'success').mockReturnValue(1)
      const info = vi.spyOn(toast, 'info').mockReturnValue(1)
      vi.stubGlobal('api', { ssh: { ensurePortForward }, shell: { openForwardedUrl } })
      useAppStore.setState({ sshTargetLabels: new Map([[targetId, 'Synthetic SSH']]) })
      const existing = scenario === 'existing' || scenario === 'ports'
      const fromPorts = scenario === 'ports'
      if (existing) {
        useAppStore.getState().setPortForwards(targetId, [forward])
      }

      const forwardedUrl = 'http://localhost:43173/preview'
      const opening = fromPorts
        ? openForwardedUrlInSystemBrowser(forwardedUrl, forward, 'ssh')
        : clickWebLink('http://localhost:4173/preview', {
            sourceOwner: { kind: 'ssh', connectionId: targetId },
            sourceTabId: TERMINAL_TAB,
            forceDestination: 'system'
          })
      if (fromPorts) {
        await launchStarted.promise
      } else {
        await ensureStarted.promise
      }
      startCreation()
      const shown = linkUiState()
      if (!existing && scenario !== 'ensure failed') {
        // Main publishes forwards before replying. Use the same store action as both IPC bridges.
        useAppStore.getState().setPortForwards(targetId, [forward])
      }
      if (scenario === 'ensure failed') {
        ensured.reject(new Error('Synthetic ensure failure'))
      } else if (!fromPorts) {
        ensured.resolve({ entry: forward, created: !existing })
      }
      if (scenario !== 'ensure failed') {
        await setImmediate()
        expect(openForwardedUrl).toHaveBeenCalledTimes(1)
        expect(linkUiState()).toEqual(shown)
      }
      if (scenario === 'new cancelled') {
        useAppStore.getState().removePendingWorktreeCreation('c1')
      }
      const before = linkUiState()
      if (scenario === 'launch failed') {
        launched.resolve({ opened: false })
      } else {
        launched.resolve({ opened: true, url: 'http://127.0.0.1:43173/preview', movedToIpv4: true })
      }
      window.dispatchEvent(new Event('blur'))
      await opening
      await vi.dynamicImportSettled()
      await setImmediate()

      expect(linkUiState()).toEqual(before)
      expect(ensurePortForward).toHaveBeenCalledTimes(fromPorts ? 0 : 1)
      expect(openForwardedUrl).toHaveBeenCalledTimes(scenario === 'ensure failed' ? 0 : 1)
      if (scenario !== 'ensure failed') {
        expect(openForwardedUrl).toHaveBeenCalledWith(
          expect.objectContaining({ url: forwardedUrl, forwardId: forward.id })
        )
        expect(useAppStore.getState().portForwardsByConnection[targetId]).toEqual([forward])
      }
      const failed = scenario === 'launch failed' || scenario === 'ensure failed'
      expect(toast.error).toHaveBeenCalledTimes(failed ? 1 : 0)
      expect(info).toHaveBeenCalledTimes(failed ? 0 : 1)
      expect(success).toHaveBeenCalledTimes(!existing && !failed ? 1 : 0)
    }
  )
})

describe('terminal file completions across visible worktree creation', () => {
  it.each(['modifier', 'popover'])(
    'keeps a real terminal %s open stale after creation has come and gone',
    async (entrance) => {
      const io = prepareLocalOpen()
      const deps = { worktreeId: SOURCE, worktreePath: SOURCE_ROOT, runtimeEnvironmentId: null }
      if (entrance === 'modifier') {
        const event = new MouseEvent('mouseup', { ctrlKey: true, metaKey: true })
        expect(handleTerminalFileLink(FILE, null, null, event, deps)).toBe(true)
      } else {
        const menu = Promise.withResolvers<TerminalLinkActionRequest>()
        expect(
          handleTerminalFileLink(FILE, null, null, new MouseEvent('mouseup'), deps, {
            paneId: 1,
            pointerGesture: { canRequestAction: () => true, dispose: () => {} },
            claimPtyMouse: () => true,
            request: menu.resolve,
            focusTerminal: () => {},
            plainClickBehavior: 'actions'
          })
        ).toBe(true)
        await (await menu.promise).primary.run()
      }
      await io.statStarted
      startCreation()
      useAppStore.getState().removePendingWorktreeCreation('c1')
      const before = linkUiState()
      io.stat.resolve({ size: 1, isDirectory: false, mtime: 0 })
      await setImmediate()

      expect(linkUiState()).toEqual(before)
      expect(toast.error).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['explicit', 'pending'],
    ['explicit', 'cancelled'],
    ['popover', 'pending'],
    ['popover', 'cancelled'],
    ['popover', 'newer terminal link']
  ])(
    'preserves a native-chat %s file open during %s unless another link wins',
    async (entrance, transition) => {
      const io = prepareLocalOpen()
      const context = { worktreeId: SOURCE, worktreePath: SOURCE_ROOT, runtimeEnvironmentId: null }
      if (entrance === 'explicit') {
        const opener = renderHook(() => useNativeChatExplicitFileOpener(context))
        opener.result.current?.open(FILE, { destination: 'editor' })
        opener.unmount()
      } else {
        const actions = nativeChatLinkActions(FILE, context)
        expect(actions).not.toBeNull()
        await actions?.primary.run()
      }
      await io.statStarted
      if (transition === 'newer terminal link') {
        openLink(PRIOR_ROOT)
        await setImmediate()
      } else {
        startCreation()
        if (transition === 'cancelled') {
          useAppStore.getState().removePendingWorktreeCreation('c1')
        }
      }
      const before = linkUiState()
      io.stat.resolve({ size: 1, isDirectory: false, mtime: 0 })
      await setImmediate()

      if (transition === 'newer terminal link') {
        expect(linkUiState()).toEqual(before)
      } else {
        expect(linkUiState()).toMatchObject({
          worktree: SOURCE,
          creation: null,
          entries: before.entries
        })
        expect(useAppStore.getState().openFiles).toContainEqual(
          expect.objectContaining({ filePath: FILE, worktreeId: SOURCE })
        )
      }
      expect(toast.error).not.toHaveBeenCalled()
    }
  )

  it.each([
    'creation entered',
    'creation cancelled',
    'creation replaced',
    'newer link request',
    'intentional click'
  ])('finishes a deferred editor open under the correct owner: %s', async (transition) => {
    const io = prepareLocalOpen()
    if (transition !== 'creation entered' && transition !== 'creation cancelled') {
      startCreation()
    }
    openLink(FILE)
    await io.statStarted
    if (transition === 'creation entered') {
      startCreation()
    } else if (transition === 'creation cancelled') {
      startCreation()
      useAppStore.getState().removePendingWorktreeCreation('c1')
    } else if (transition === 'creation replaced') {
      startCreation('c2')
    } else if (transition === 'newer link request') {
      beginLinkOpenRequest()
    }
    const before = linkUiState()

    io.stat.resolve({ size: 1, isDirectory: false, mtime: 0 })
    await setImmediate()
    if (transition === 'intentional click') {
      expect(linkUiState()).toMatchObject({ worktree: SOURCE, creation: null })
      expect(useAppStore.getState().pendingWorktreeCreations.c1).toBeDefined()
      expect(useAppStore.getState().openFiles).toEqual(
        expect.arrayContaining([expect.objectContaining({ filePath: FILE, worktreeId: SOURCE })])
      )
    } else {
      expect(linkUiState()).toEqual(before)
    }
    expect(toast.error).not.toHaveBeenCalled()
  })

  it.each([true, false])('rechecks an HTML OS fallback (creation entered: %s)', async (entered) => {
    const io = prepareLocalOpen()
    openLink(HTML, { browserDestination: 'system' })
    io.stat.resolve({ size: 1, isDirectory: false, mtime: 0 })
    await io.osStarted
    if (entered) {
      startCreation()
    }
    const before = linkUiState()

    io.os.resolve(false)
    await setImmediate()
    if (entered) {
      expect(linkUiState()).toEqual(before)
    } else {
      expect(useAppStore.getState().activeWorktreeId).toBe(SOURCE)
      expect(useAppStore.getState().browserTabsByWorktree[SOURCE]).toHaveLength(1)
    }
    expect(toast.error).not.toHaveBeenCalled()
  })

  it.each([
    ['path lookup', 'pending'],
    ['path lookup', 'cancelled'],
    ['path lookup', 'outside'],
    ['OS file open', 'pending'],
    ['OS folder open', 'pending'],
    ['OS folder open', 'outside']
  ] as const)('reports only current %s failures (creation: %s)', async (stage, creation) => {
    const io = prepareLocalOpen()
    const folder = stage === 'OS folder open'
    const usesOs = stage !== 'path lookup'
    openLink(folder ? `${SOURCE_ROOT}/src` : FILE, { openWithSystemDefault: usesOs })
    await io.statStarted
    if (usesOs) {
      io.stat.resolve({ size: 0, isDirectory: folder, mtime: 0 })
      await io.osStarted
    }
    if (creation !== 'outside') {
      startCreation()
      if (creation === 'cancelled') {
        useAppStore.getState().removePendingWorktreeCreation('c1')
      }
    }
    const before = linkUiState()

    const error = new Error('The requested path could not be opened')
    if (usesOs) {
      io.os.reject(error)
    } else {
      io.stat.reject(error)
    }
    await setImmediate()
    expect(linkUiState()).toEqual(before)
    expect(toast.error).toHaveBeenCalledTimes(creation === 'outside' ? 1 : 0)
  })

  it.each([true, false])(
    'keeps only the current explicit-group refusal (overtaken: %s)',
    async (overtaken) => {
      seedSourceTerminal()
      const io = prepareLocalOpen()
      openLink(HTML, { sourceTabId: TERMINAL_TAB, openInSourceGroup: true })
      await io.statStarted
      if (overtaken) {
        startCreation()
        useAppStore.getState().removePendingWorktreeCreation('c1')
      }
      const before = linkUiState()
      io.stat.resolve({ size: 1, isDirectory: false, mtime: 0 })
      await setImmediate()
      expect(linkUiState()).toEqual(before)
      expect(toast.error).toHaveBeenCalledTimes(overtaken ? 0 : 1)
    }
  )

  it('cleans up only its own HTML tab when creation overtakes a pending browser reveal', async () => {
    seedSourceTerminal()
    const io = prepareLocalOpen()
    const store = useAppStore.getState()
    const existing = store.createBrowserTab(SOURCE, 'https://example.invalid/', { activate: false })
    const answering = Promise.withResolvers<{ tabId: string; settle: (id: string) => void }>()
    useAppStore.setState({
      createBrowserTab: (worktreeId, url, options) => {
        const tab = store.createBrowserTab(worktreeId, url, options)
        const unified = useAppStore
          .getState()
          .unifiedTabsByWorktree[worktreeId]?.find((candidate) => candidate.entityId === tab.id)
        if (!unified) {
          throw new Error('The test browser tab did not draw')
        }
        answering.resolve({
          tabId: unified.id,
          settle: beginPendingTab(unified.id, worktreeId, tab.id, { kind: 'open' })
        })
        return tab
      }
    })
    openLink(HTML, { sourceTabId: TERMINAL_TAB, browserDestination: 'orca' })
    io.stat.resolve({ size: 1, isDirectory: false, mtime: 0 })
    const { tabId, settle } = await answering.promise
    startCreation()
    settle(tabId)
    await setImmediate()

    expect(linkUiState()).toMatchObject({ worktree: PRIOR, creation: 'c1' })
    expect(useAppStore.getState().browserTabsByWorktree[SOURCE]?.map((tab) => tab.id)).toEqual([
      existing.id
    ])
    expect(toast.error).not.toHaveBeenCalled()
  })

  it.each([
    ['path lookup', 'miss'],
    ['path lookup', 'hit'],
    ['line reveal', 'miss'],
    ['line reveal', 'hit']
  ] as const)('supersedes an admitted %s only for a link hit: %s', async (stage, gesture) => {
    const io = prepareLocalOpen()
    seedSourceTerminal()
    const terminal = new Terminal({ cols: 100, rows: 4 })
    const hit = gesture === 'hit'
    const priorRoot = '/repos/repo-1/prior'
    const cache: TerminalPathExistsCache = new Map()
    writeTerminalPathExistence(
      cache,
      getTerminalPathExistsCacheKey({ absolutePath: `${SOURCE_ROOT}/console.log` }),
      false
    )
    const deps = {
      startupCwd: SOURCE_ROOT,
      worktreeId: SOURCE,
      worktreePath: SOURCE_ROOT,
      runtimeEnvironmentId: null,
      pathExistsCache: cache,
      onOpenFailure: showFileLinkOpenFailureToast
    }
    const clickAtRow = (y: number) =>
      openFilePathLinkAtBufferPosition(terminal.buffer.active, { x: 2, y }, terminal.cols, deps)
    const isOpen = () => useAppStore.getState().openFiles.some((file) => file.filePath === FILE)
    try {
      await new Promise<void>((resolve) =>
        terminal.write(`${FILE}:7:3\r\n${hit ? priorRoot : 'console.log'}`, resolve)
      )
      const frames = new Map<number, FrameRequestCallback>()
      let nextFrameId = 0
      vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
        const id = ++nextFrameId
        frames.set(id, callback)
        return id
      })
      vi.stubGlobal('cancelAnimationFrame', (id: number) => {
        frames.delete(id)
      })

      expect(clickAtRow(1)).toBe(true)
      await io.statStarted
      const stat = { size: 1, isDirectory: false, mtime: 0 }
      if (stage === 'line reveal') {
        io.stat.resolve(stat)
        await setImmediate()
        expect(isOpen()).toBe(true)
        expect(useAppStore.getState().pendingEditorReveal).toBeNull()
        expect(frames.size).toBe(1)
      }

      expect(clickAtRow(2)).toBe(hit)
      if (stage === 'path lookup') {
        io.stat.resolve(stat)
      }
      await setImmediate()
      for (const [id, callback] of frames) {
        frames.delete(id)
        callback(0)
      }

      expect(isOpen()).toBe(stage === 'line reveal' || !hit)
      const reveal = useAppStore.getState().pendingEditorReveal
      if (hit) {
        expect(useAppStore.getState().activeWorktreeId).toBe(PRIOR)
        expect(reveal).toBeNull()
      } else {
        expect(reveal).toMatchObject({ filePath: FILE, line: 7, column: 3 })
      }
      expect(toast.error).not.toHaveBeenCalled()
    } finally {
      terminal.dispose()
    }
  })

  it.each(['pending', 'cancelled', 'current', 'miss', 'hit'])(
    'keeps wrapped-probe fallback to a local root scoped to the physical click: %s',
    async (transition) => {
      const requested = Promise.withResolvers<string[]>()
      const reply = Promise.withResolvers<boolean[]>()
      vi.stubGlobal('api', {
        shell: {
          pathsExist: (paths: string[]) => {
            requested.resolve(paths)
            return reply.promise
          }
        }
      })
      const terminal = new Terminal({ cols: SOURCE_ROOT.length + 3, rows: 4 })
      try {
        await new Promise<void>((resolve) => terminal.write(`${SOURCE_ROOT} extra.txt`, resolve))
        if (transition === 'current') {
          startCreation()
        }
        expect(
          openFilePathLinkAtBufferPosition(terminal.buffer.active, { x: 2, y: 1 }, terminal.cols, {
            startupCwd: SOURCE_ROOT,
            worktreeId: SOURCE,
            worktreePath: SOURCE_ROOT,
            runtimeEnvironmentId: null,
            onOpenFailure: showFileLinkOpenFailureToast
          })
        ).toBe(true)
        const paths = await requested.promise
        expect(paths).toContain(`${SOURCE_ROOT} extra.txt`)
        if (transition === 'miss' || transition === 'hit') {
          const next = new Terminal({ cols: 80, rows: 4 })
          const cache: TerminalPathExistsCache = new Map()
          writeTerminalPathExistence(
            cache,
            getTerminalPathExistsCacheKey({ absolutePath: `${SOURCE_ROOT}/console.log` }),
            false
          )
          try {
            await new Promise<void>((resolve) =>
              next.write(transition === 'hit' ? PRIOR_ROOT : 'console.log', resolve)
            )
            expect(
              openFilePathLinkAtBufferPosition(next.buffer.active, { x: 2, y: 1 }, next.cols, {
                startupCwd: SOURCE_ROOT,
                worktreeId: SOURCE,
                worktreePath: SOURCE_ROOT,
                runtimeEnvironmentId: null,
                pathExistsCache: cache
              })
            ).toBe(transition === 'hit')
            await setImmediate()
            expect(useAppStore.getState().activeWorktreeId).toBe(PRIOR)
          } finally {
            next.dispose()
          }
        } else if (transition !== 'current') {
          startCreation()
          if (transition === 'cancelled') {
            useAppStore.getState().removePendingWorktreeCreation('c1')
          }
        }
        const before = linkUiState()
        reply.resolve(paths.map(() => false))
        await setImmediate()

        if (transition === 'current' || transition === 'miss') {
          expect(linkUiState()).toMatchObject({ worktree: SOURCE, creation: null })
          expect(selectRightSidebarOwnerId(useAppStore.getState())).toBe(SOURCE)
          expect(useAppStore.getState().pendingWorktreeCreations).toBe(before.entries)
          expect(linkUiState().explorerViews).toBe(before.explorerViews)
          expect(linkUiState().searches).toBe(before.searches)
        } else {
          expect(linkUiState()).toEqual(before)
          if (transition === 'pending') {
            useAppStore.getState().removePendingWorktreeCreation('c1')
            await setImmediate()
            expect(linkUiState()).toEqual({ ...before, creation: null, entries: {} })
          }
        }
        expect(toast.error).not.toHaveBeenCalled()
      } finally {
        terminal.dispose()
      }
    }
  )

  it('switches to a deliberate catalog-known local root while leaving the creation in the background', async () => {
    prepareLocalOpen()
    startCreation()
    const entry = useAppStore.getState().pendingWorktreeCreations.c1
    openLink(SOURCE_ROOT)
    await setImmediate()

    expect(linkUiState()).toMatchObject({ worktree: SOURCE, host: 'local', creation: null })
    expect(useAppStore.getState().pendingWorktreeCreations.c1).toBe(entry)
    expect(toast.error).not.toHaveBeenCalled()
  })
})
