import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BackendWindowHostAction } from '../../shared/backend/backend-window-host-contract'
import type { Bot } from '../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY, workspaceIdentityOf } from '../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { createBackendWindowTitles } from './backend-window-titles'

function stubPorts(
  runtime: OrcaRuntimeService,
  opts: {
    readonly existingFolders?: ReadonlySet<ReturnType<typeof workspaceIdentityOf>>
    readonly hasBot?: () => boolean
    readonly title: (floatingLabel?: string) => string
    readonly translateLabel?: (key: 'mainWindow' | 'floatingTerminal') => string
  }
) {
  runtime.windowOwnership.setPorts({
    catalog: {
      getMembershipInput: () => ({ rows: [] }),
      getRestoreCatalogSnapshot: () => ({
        registeredProjects: new Set(),
        existingFolderWorkspaces: new Set(opts.existingFolders ?? [])
      }),
      hasProject: () => true,
      ...(opts.hasBot ? { hasBot: opts.hasBot } : {}),
      findWorkspaceRow: () => ({ exists: true, isArchived: false, isFolder: true }),
      getMainActiveWorkspace: () => null,
      getMainActiveRepoId: () => null,
      describeClaimTitle: (_c, o) => opts.title(o?.floatingTerminalLabel),
      describeClaimTitles: (claims, o) => claims.map(() => opts.title(o?.floatingTerminalLabel))
    },
    windows: {
      isLive: () => true,
      isReady: () => true,
      ...(opts.translateLabel ? { translateLabel: opts.translateLabel } : {}),
      openWindow: () => true,
      waitUntilReady: async () => true,
      destroyWindow: () => {},
      closeWindow: () => {},
      focusWindow: () => true,
      requestRelease: async (_k, req) => ({ transferId: req.transferId, heldInput: {} }),
      notifyReleaseAborted: () => {},
      broadcastChanged: () => {},
      sendMoved: () => {},
      sendMoveFailed: () => {},
      getBounds: () => null,
      listRegisteredWindowKeys: () => [MAIN_WINDOW_KEY]
    }
  })
}

describe('createBackendWindowTitles', () => {
  afterEach(async () => {
    await closeTestStores()
    if (testState.dir) {
      await rm(testState.dir, { recursive: true, force: true })
      testState.dir = ''
    }
  })

  it('dedupes unchanged titles, re-sends on label change with translated floating title, and always sends on ownership change or reconnect', async () => {
    testState.dir = await mkdtemp(join(tmpdir(), 'backend-win-titles-'))
    const store = createStore()
    store.addRepo(
      makeRepo({ id: 'repo-1', path: testState.dir, kind: 'folder', displayName: 'Repo 1' })
    )
    const runtime = new OrcaRuntimeService(store)
    const sent: Extract<BackendWindowHostAction, { type: 'titles' }>[] = []

    const publisher = createBackendWindowTitles({
      runtime,
      store,
      send: (action) => {
        if (action.type === 'titles') {
          sent.push(action)
        }
      }
    })
    stubPorts(runtime, {
      title: (floatingLabel) => floatingLabel ?? 'Floating Terminal',
      translateLabel: (key) => publisher.translateLabel(key)
    })

    try {
      const claim = await runtime.windowOwnership.claim(
        { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'folder:repo-1' },
        'new-window',
        { cause: 'user' }
      )
      expect(claim.ok).toBe(true)
      const secKey = claim.ok ? claim.windowKey : ''
      expect(sent.at(-1)).toEqual({
        type: 'titles',
        titles: { [secKey]: 'Floating Terminal' },
        needsYou: []
      })
      const afterClaim = sent.length

      // Unchanged publish ticks and unchanged store writes send nothing.
      publisher.publish()
      publisher.publish()
      store.updateRepo({ id: 'repo-1' }, { displayName: 'Repo 1' })
      expect(sent).toHaveLength(afterClaim)

      // Label change on window:visibility re-sends with the translated floating terminal title.
      const deLabels = { mainWindow: 'Hauptfenster', floatingTerminal: 'Schwebendes Terminal' }
      publisher.onVisibility(deLabels, false)
      expect(runtime.windowOwnership.describeWindowTitle(MAIN_WINDOW_KEY)).toBe('Hauptfenster')
      expect(sent).toHaveLength(afterClaim + 1)
      expect(sent.at(-1)).toEqual({
        type: 'titles',
        titles: { [secKey]: 'Schwebendes Terminal' },
        needsYou: []
      })

      // Repeating identical labels sends nothing; reconnect forces a publish even when unchanged.
      publisher.onVisibility(deLabels, false)
      expect(sent).toHaveLength(afterClaim + 1)
      publisher.onVisibility(deLabels, true)
      expect(sent).toHaveLength(afterClaim + 2)

      // Ownership change always sends (e.g. releasing the secondary window back to main).
      await runtime.windowOwnership.release(secKey)
      expect(sent).toHaveLength(afterClaim + 3)
      expect(sent.at(-1)).toEqual({ type: 'titles', titles: {}, needsYou: [] })
    } finally {
      publisher.dispose()
    }
    const afterDispose = sent.length
    publisher.publish(true)
    expect(sent).toHaveLength(afterDispose)
  })

  it('publishes bot needs-you entries and clears them when needsYou count drops to zero', async () => {
    testState.dir = await mkdtemp(join(tmpdir(), 'backend-win-bot-titles-'))
    const store = createStore()
    store.updateSettings({ botsEnabled: true })
    const bot: Bot = {
      id: 'bot-1',
      name: 'Ops Bot',
      hostId: LOCAL_EXECUTION_HOST_ID,
      folder: 'ops-bot',
      folderWorkspaceId: 'bot-folder-1',
      agent: 'claude',
      avatar: null,
      paused: false,
      notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
      members: [],
      slack: null,
      linear: null,
      github: null,
      chatSessionId: 'home-session',
      createdAt: 1,
      updatedAt: 1
    }
    store.saveBot(bot)
    const runtime = new OrcaRuntimeService(store)
    const homeKey = folderWorkspaceKey(bot.folderWorkspaceId)
    const homeWs = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, homeKey)
    const sent: Extract<BackendWindowHostAction, { type: 'titles' }>[] = []

    stubPorts(runtime, {
      existingFolders: new Set([homeWs]),
      hasBot: () => true,
      title: () => bot.name
    })
    vi.spyOn(runtime.botItems, 'needsYouCounts').mockResolvedValue({
      counts: { [bot.id]: 2 },
      at: 1_000
    })
    const clientListeners: Parameters<OrcaRuntimeService['onClientEvent']>[0][] = []
    const origOnClientEvent = runtime.onClientEvent.bind(runtime)
    vi.spyOn(runtime, 'onClientEvent').mockImplementation((listener, opts) => {
      clientListeners.push(listener)
      return origOnClientEvent(listener, opts)
    })

    const publisher = createBackendWindowTitles({
      runtime,
      store,
      send: (action) => {
        if (action.type === 'titles') {
          sent.push(action)
        }
      }
    })

    try {
      const claim = await runtime.windowOwnership.claim(
        { kind: 'bot', hostId: LOCAL_EXECUTION_HOST_ID, homeWorkspaceKey: homeKey, botId: bot.id },
        'new-window',
        { cause: 'user' }
      )
      expect(claim.ok).toBe(true)
      await vi.waitFor(() =>
        expect(sent.at(-1)?.needsYou).toEqual([{ key: `bot-needs-you/${bot.id}`, ws: homeWs }])
      )

      const countBefore = sent.length
      const emitZero = () =>
        clientListeners.forEach((fn) =>
          fn({ type: 'botsChanged', needsYou: { counts: { [bot.id]: 0 }, at: 2_000 } })
        )
      emitZero()
      expect(sent.length).toBe(countBefore + 1)
      expect(sent.at(-1)?.needsYou).toEqual([])
      emitZero()
      expect(sent.length).toBe(countBefore + 1)
    } finally {
      publisher.dispose()
    }
  })
})
