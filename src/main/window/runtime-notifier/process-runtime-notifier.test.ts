import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { projectIdentityOf, workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RuntimeWindowPart } from '../../runtime/window-ownership/runtime-window-part'
import { WindowOwnershipService } from '../../runtime/window-ownership/window-ownership'
import {
  appWindowByKey,
  registerAppWindow,
  resetAppWindowRegistryForTests
} from '../app-window-registry'
import { throwLikeDestroyed } from '../ownership/destroyed-window.test-fixture'
import { setWorkspaceOwnerWindowResolver } from '../workspace-window-owner'
import { ensureProcessRuntimeNotifier } from './process-runtime-notifier'

vi.mock('electron', () => ({ ipcMain: {}, BrowserWindow: {} }))

const WORKSPACE = 'repo::/work/app'
const place = { hostId: 'local', workspaceKey: WORKSPACE } as const

it("sends a move's sleep notices to the owner and to a window with only a pulled-out tab", async () => {
  onTestFinished(resetAppWindowRegistryForTests)
  const keyByWindow = new Map<unknown, string>()
  for (const [index, [windowKey, kind]] of (
    [
      ['main', 'main'],
      ['win-app', 'workspace'],
      ['win-tab', 'tab'],
      ['win-other', 'workspace']
    ] as const
  ).entries()) {
    const webContents = Object.assign(new EventEmitter(), {
      id: index + 1,
      isDestroyed: () => false
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the registry reads only these window members.
    const window = Object.assign(new EventEmitter(), {
      webContents,
      isDestroyed: () => false
    }) as unknown as BrowserWindow
    registerAppWindow(window, { kind, restore: 'none', windowKey })
    keyByWindow.set(window, windowKey)
  }
  const windowOwnership = new WindowOwnershipService({
    catalog: {
      getMembershipInput: () => ({ rows: [] }),
      getRestoreCatalogSnapshot: () => ({
        registeredProjects: new Set([projectIdentityOf('local', 'repo')]),
        existingFolderWorkspaces: new Set()
      }),
      hasProject: () => true,
      findWorkspaceRow: () => ({ exists: true, isArchived: false }),
      getMainActiveWorkspace: () => null,
      getMainActiveRepoId: () => null
    }
  })
  const view = { activeWorkspace: place, activeRepoId: null }
  await windowOwnership.beginRestore(
    Promise.resolve([
      {
        windowKey: 'win-app',
        kind: 'workspace',
        payload: { v: 1, claims: [{ kind: 'workspace', ...place }], view }
      },
      {
        windowKey: 'win-tab',
        kind: 'tab',
        payload: { v: 1, claims: [{ kind: 'group', ...place, groupId: 'group-notes' }], view }
      }
    ])
  )
  const setNotifier = vi.fn<RuntimeWindowPart['setNotifier']>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this notice reads only these runtime members.
  const runtime = {
    parts: {
      events: { clientEvents: { on: () => () => {} } },
      catalog: { resolveWorkspaceIdentity: (key: string) => workspaceIdentityOf('local', key) },
      window: { windowOwnership, setNotifier }
    }
  } as unknown as OrcaRuntimeService
  const sentTo: (string | undefined)[] = []
  ensureProcessRuntimeNotifier(runtime, {
    replySource: { on: vi.fn(), removeListener: vi.fn() },
    windowByKey: (key) => appWindowByKey(key)?.window ?? null,
    windowById: () => null,
    fallbackFullWindow: () => null,
    sendToWindow: (window) => {
      sentTo.push(keyByWindow.get(window))
      return true
    },
    sendToAllFull: () => false,
    raiseWindow: () => {}
  })

  setNotifier.mock.calls[0]?.[0]?.workspaceSleepChanged({
    worktreeId: WORKSPACE,
    phase: 'started',
    projectMovePauseId: 'move-1'
  })

  expect(sentTo.toSorted()).toEqual(['win-app', 'win-tab'])
})

it('still answers a reveal in a live window after another window closes with a reveal pending', async () => {
  vi.useFakeTimers()
  onTestFinished(() => {
    setWorkspaceOwnerWindowResolver(null)
    vi.useRealTimers()
  })
  const makeWindow = (id: number) => {
    let destroyed = false
    const sent: { channel: string; payload: unknown }[] = []
    const webContents = Object.assign(new EventEmitter(), {
      id,
      isDestroyed: () => destroyed,
      send: (channel: string, payload: unknown) => {
        sent.push({ channel, payload })
      }
    })
    const window = Object.assign(new EventEmitter(), {
      webContents,
      isDestroyed: () => destroyed,
      isFocused: () => true,
      isVisible: () => true,
      isMinimized: () => false
    })
    return {
      window,
      webContents,
      sent,
      close: () => {
        destroyed = true
        throwLikeDestroyed(webContents)
        webContents.emit('destroyed')
        window.emit('closed')
      }
    }
  }
  const liveWin = makeWindow(10)
  const closingWin = makeWindow(20)
  const replySource = new EventEmitter()
  setWorkspaceOwnerWindowResolver((worktreeId) =>
    worktreeId === 'ws-closing'
      ? { windowKey: 'win-closing', window: closingWin.window }
      : { windowKey: 'main', window: liveWin.window }
  )
  const setNotifier = vi.fn<RuntimeWindowPart['setNotifier']>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: revealTerminalSession only reads graph.listPtyIdsForWorktree and windowIdReportingWorkspace.
  const runtime = {
    parts: {
      events: { clientEvents: { on: () => () => {} } },
      graph: { listPtyIdsForWorktree: () => [] },
      window: { setNotifier, windowIdReportingWorkspace: () => null }
    }
  } as unknown as OrcaRuntimeService
  ensureProcessRuntimeNotifier(runtime, {
    replySource,
    windowByKey: () => null,
    windowById: () => null,
    fallbackFullWindow: () => null,
    sendToWindow: (target, channel, payload) => {
      target.webContents.send(channel, payload)
      return true
    },
    sendToAllFull: () => false,
    raiseWindow: () => {}
  })
  const notifier = setNotifier.mock.calls[0]?.[0]
  const stale = Promise.resolve(
    notifier!.revealTerminalSession('ws-closing', { ptyId: 'pty-closing' })
  ).then(
    (value) => ({ ok: value }),
    (error: Error) => ({ error: error.message })
  )
  const live = Promise.resolve(notifier!.revealTerminalSession('ws-live', { ptyId: 'pty-live' }))
  const livePayload = liveWin.sent[0]?.payload
  const liveRequestId =
    livePayload &&
    typeof livePayload === 'object' &&
    'requestId' in livePayload &&
    typeof livePayload.requestId === 'string'
      ? livePayload.requestId
      : ''

  closingWin.close()
  replySource.emit(
    'terminal:tabCreateReply',
    { sender: liveWin.webContents },
    { requestId: liveRequestId, tabId: 'tab-live', title: 'Live' }
  )

  await expect(live).resolves.toEqual({ tabId: 'tab-live', title: 'Live' })
  await vi.advanceTimersByTimeAsync(10_500)
  await expect(stale).resolves.toEqual({ error: 'Terminal reveal timed out' })
  expect(replySource.listenerCount('terminal:tabCreateReply')).toBe(0)
})

it('cancels an in-flight revealTerminalPane in the renderer when aborted or timed out', async () => {
  vi.useFakeTimers()
  onTestFinished(() => {
    setWorkspaceOwnerWindowResolver(null)
    vi.useRealTimers()
  })
  const sent: { channel: string; payload: Record<string, unknown> }[] = []
  const webContents = Object.assign(new EventEmitter(), {
    id: 30,
    isDestroyed: () => false,
    send: (channel: string, payload: Record<string, unknown>) => {
      sent.push({ channel, payload })
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: relay reads only webContents and isDestroyed.
  const win = Object.assign(new EventEmitter(), {
    webContents,
    isDestroyed: () => false
  }) as unknown as BrowserWindow
  const replySource = new EventEmitter()
  const raiseWindow = vi.fn()
  const setNotifier = vi.fn<RuntimeWindowPart['setNotifier']>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: revealTerminalPane only resolves the owner window.
  const runtime = {
    parts: {
      events: { clientEvents: { on: () => () => {} } },
      catalog: {
        resolveWorkspaceIdentity: (key: string, hostId?: ExecutionHostId | null) =>
          workspaceIdentityOf(hostId ?? 'local', key)
      },
      window: {
        setNotifier,
        windowOwnership: { groups: { ownerOfTab: () => 'main' } }
      }
    }
  } as unknown as OrcaRuntimeService
  ensureProcessRuntimeNotifier(runtime, {
    replySource,
    windowByKey: () => win,
    windowById: () => null,
    fallbackFullWindow: () => win,
    sendToWindow: () => true,
    sendToAllFull: () => false,
    raiseWindow
  })
  const notifier = setNotifier.mock.calls[0]?.[0]
  const abort = new AbortController()
  const startedAt = Date.now()
  const pending = notifier!.revealTerminalPane(
    { worktreeId: WORKSPACE, tabId: 'tab-1', leafId: null, executionHostId: 'runtime:env-1' },
    { signal: abort.signal, timeoutMs: 3_000 }
  )
  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatchObject({
    channel: 'ui:revealTerminalPane',
    payload: {
      worktreeId: WORKSPACE,
      tabId: 'tab-1',
      deadlineAtMs: startedAt + 2_750
    }
  })
  const requestId = String(sent[0]?.payload.requestId)
  abort.abort()

  await expect(pending).resolves.toBe(false)
  expect(raiseWindow).not.toHaveBeenCalled()
  expect(replySource.listenerCount('ui:terminalPaneRevealReply')).toBe(0)
  expect(sent[1]).toEqual({
    channel: 'ui:revealTerminalPane',
    payload: { requestId, cancel: true }
  })

  sent.length = 0
  const timedOut = notifier!
    .revealTerminalPane(
      { worktreeId: WORKSPACE, tabId: 'tab-1', leafId: null, executionHostId: 'runtime:env-1' },
      { timeoutMs: 2_500 }
    )
    .then(
      (value) => ({ ok: value }),
      (error: Error) => ({ error: error.message })
    )
  const timeoutRequestId = String(sent[0]?.payload.requestId)
  await vi.advanceTimersByTimeAsync(2_500)
  await expect(timedOut).resolves.toEqual({ error: 'terminal_reveal_timeout' })
  expect(sent[1]).toEqual({
    channel: 'ui:revealTerminalPane',
    payload: { requestId: timeoutRequestId, cancel: true }
  })
  expect(replySource.listenerCount('ui:terminalPaneRevealReply')).toBe(0)
})
