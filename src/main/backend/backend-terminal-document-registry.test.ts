import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import { paneKeyPtyId } from '../pty/pane/key-state'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { backendAgentStatusPublisher } from './backend-core-ipc-registration'
import type { BackendServiceCleanup } from './service-composition'
import { getPtyHostBindings } from '../runtime/terminal/pty/pty-host-bindings'
import { BackendServerPreview } from './backend-server-preview'
import {
  encodeTerminalStreamFrame,
  encodeTerminalStreamJson,
  TerminalStreamOpcode
} from '#shared/terminal/stream/terminal-stream-protocol'
import { BackendTerminalPreview } from './backend-terminal-preview'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { afterEach, expect, it } from 'vitest'
import type { BackendDocumentBinding } from '#shared/backend/backend-service-contract'
import type { BackendStreamFrame } from '#shared/backend/backend-terminal-port-contract'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { projectIdentityOf, workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import { createPtyIpcSession } from '../ipc/pty/session'
import { wirePtyIpcSession } from '../ipc/pty/delivery/wire-session'
import { disposeActivePtyWindowHolders } from '../ipc/pty/delivery/pty-window-holder'
import { disposePtyIpc } from '../ipc/pty/register-handlers'
import { listProcessesWithHostScopeFromRuntimeController } from '../ipc/pty/runtime/inventory-operations'
import { startFirstWindowStartupServices } from '../startup/pty-startup/first-window-startup-services'
import { registerHeadlessPtyRuntime } from '../ipc/pty/register-headless-runtime'
import { ptyIncarnationById, ptyOwnership } from '../providers/pty/ownership-state'
import { LocalPtyProvider } from '../providers/local-pty/local-pty-provider'
import { getLocalPtyProvider, setLocalPtyProvider } from '../providers/pty/registry'
import { Store } from '../persistence/loading-store/store'
import { BackendAdoptedPtys } from './backend-adopted-ptys'
import { createBackendTerminalIpcHost } from './backend-terminal-ipc-host'
import { BackendTerminalDocumentRegistry } from './backend-terminal-document-registry'

function document(webContentsId: number, windowKey: string): BackendDocumentBinding {
  return {
    webContentsId,
    windowKey,
    id: crypto.randomUUID(),
    role: 'main',
    kind: 'main',
    windowId: webContentsId,
    trust: 'full',
    incarnation: 'one'
  }
}

afterEach(disposeActivePtyWindowHolders)

it('admits a pending spawn once for its window and drops a cancelled spawn', async () => {
  const host = createBackendTerminalIpcHost()
  const session = createPtyIpcSession({})
  wirePtyIpcSession(session)
  host.desktopTerminal.onInstalled(session)
  const spawned: string[] = []
  getPtyHostBindings().ipc.handle('pty:spawn', (event, name: string) => {
    spawned.push(name)
    return session.ptyWindowHolders.resolveSlotForSender(event.sender)?.webContentsId
  })
  const spawn = (name: string, signal: AbortSignal) =>
    host.invoke({ channel: 'pty:spawn', senderId: 2, args: [name] }, signal)
  try {
    const gone = new AbortController()
    const cancelled = spawn('old', gone.signal)
    gone.abort(new Error('reloaded'))
    await expect(cancelled).rejects.toThrow('reloaded')
    const pending = spawn('current', new AbortController().signal)
    host.direct.onAdmit(document(1, 'main'), () => true)
    await Promise.resolve()
    host.direct.onAdmit(document(2, 'secondary'), () => true)
    await expect(pending).resolves.toBe(2)
    expect(spawned).toEqual(['current'])
  } finally {
    host.dispose()
  }
})

it('releases only the reloading holder’s debt, preserves its PTYs and falls back on close', () => {
  const session = createPtyIpcSession({})
  wirePtyIpcSession(session)
  const registry = new BackendTerminalDocumentRegistry(session)
  const main = document(1, 'main')
  const second = document(2, 'secondary')
  const replacement = document(2, 'secondary')
  registry.admit(main, () => true)
  registry.admit(second, () => true)
  expect(registry.movePtyToWindow('a', 'secondary')).toBe(true)
  expect(registry.movePtyToWindow('a', 'missing')).toBe(false)
  const send = (id: string): boolean => session.sendPtyDataToRenderer(id, { id, data: 'xyz' })
  send('a')
  send('b')
  expect(session.rendererInFlightTotalChars).toBe(6)
  registry.onRetire(second, 'replaced')
  expect(session.rendererInFlightTotalChars).toBe(3)
  expect(session.ptyWindowHolders.resolveLiveSlot('a')).toBeNull()
  registry.admit(replacement, () => true)
  registry.onRetire(second, 'closed')
  expect(session.ptyWindowHolders.resolveLiveSlot('a')?.webContents).toBe(registry.sender(2))
  send('a')
  expect(session.rendererInFlightTotalChars).toBe(6)
  registry.onRetire(replacement, 'closed')
  expect(session.rendererInFlightTotalChars).toBe(3)
  expect(session.ptyWindowHolders.resolveLiveSlot('a')?.webContentsId).toBe(1)
  registry.onRetire(main, 'replaced')
  registry.closeRetired(main.id)
  expect(session.ptyWindowHolders.getDefaultSlot()).toBeNull()
})

it('falls back to unheld when moving a PTY to a closed or retired main window, but not a missing secondary', () => {
  const session = createPtyIpcSession({})
  wirePtyIpcSession(session)
  const registry = new BackendTerminalDocumentRegistry(session)
  const main = document(1, 'main')
  const second = document(2, 'secondary')
  try {
    registry.admit(main, () => true)
    registry.admit(second, () => true)
    expect(registry.movePtyToWindow('pty-closed-main', 'secondary')).toBe(true)
    session.sendPtyDataToRenderer('pty-closed-main', { id: 'pty-closed-main', data: 'abcde' })
    expect(session.rendererInFlightTotalChars).toBe(5)

    // Close main: releasing a secondary window back to main must succeed via unheld fallback.
    registry.onRetire(main, 'closed')
    expect(registry.movePtyToWindow('pty-closed-main', 'missing')).toBe(false)
    expect(registry.movePtyToWindow('pty-closed-main', 'main')).toBe(true)
    expect(session.ptyWindowHolders.resolveLiveSlot('pty-closed-main')).toBeNull()
    expect(session.rendererInFlightTotalChars).toBe(0)

    // Retired (reloading) main also succeeds via unheld fallback.
    const mainReloading = document(3, 'main')
    registry.admit(mainReloading, () => true)
    expect(registry.movePtyToWindow('pty-retired-main', 'secondary')).toBe(true)
    registry.onRetire(mainReloading, 'replaced')
    expect(registry.movePtyToWindow('pty-retired-main', 'main')).toBe(true)
    expect(session.ptyWindowHolders.resolveLiveSlot('pty-retired-main')).toBeNull()
  } finally {
    registry.dispose()
  }
})

it('isolates preview output, credit and presence by admitted document lifetime', async () => {
  const runtime = new OrcaRuntimeService(null)
  const ptyId = 'folder:f-1@@serve-1'
  const snapshot = { data: 'start', cols: 80, rows: 24 }
  runtime.parts.screens.serializeTerminalBuffer = async () => snapshot
  const host = createBackendTerminalIpcHost()
  const previews = new BackendTerminalPreview(runtime)
  const direct = previews.withPty(host.direct)
  const main = document(1, 'main')
  const popout = {
    ...document(2, 'preview'),
    role: 'popout',
    kind: 'dashboard',
    trust: 'companion'
  } as const
  const space = {
    ...document(3, 'space'),
    role: 'space',
    kind: 'space',
    trust: 'companion'
  } as const
  const frames: BackendStreamFrame[] = []
  const signal = new AbortController().signal
  const connect = (binding: BackendDocumentBinding) =>
    direct.invoke(binding, 'terminalPreview:connect', { ptyId }, signal)
  try {
    for (const binding of [main, popout, space]) {
      direct.onAdmit(binding, (frame) => {
        frames.push(frame)
        return true
      })
    }
    await expect(connect(space)).rejects.toThrow('unavailable')
    expect(runtime.parts.views.hasRawTerminalViewSubscriber(ptyId)).toBe(false)
    await expect(
      direct.invoke(
        main,
        'terminalPreview:connect',
        {
          ptyId: 'person:f-1:bot-1:usr_mate@@serve-2'
        },
        signal
      )
    ).resolves.toEqual({ snapshot: null, replay: [] })
    await expect(connect(main)).resolves.toEqual({ snapshot, replay: [] })
    direct.onRetire(main, 'closed')
    expect(runtime.parts.views.hasRawTerminalViewSubscriber(ptyId)).toBe(false)
    await expect(connect(popout)).resolves.toEqual({ snapshot, replay: [] })
    const data = 'x'.repeat(65536)
    runtime.parts.output.terminalStreamConsumers.publish(ptyId, data, () => ({}))
    runtime.parts.views.terminalSizes.events.notifyResize(ptyId, {
      cols: 90,
      rows: 25,
      displayMode: 'desktop',
      reason: 'resize'
    })
    expect(frames).toEqual([
      { t: 'tp', c: 'terminalPreview:data', p: { type: 'data', ptyId, data, bytes: 65536 } }
    ])
    direct.onStream(popout, { t: 'tp', c: 'terminalPreview:ack', p: { ptyId, bytes: 65536 } })
    expect(frames[1]).toEqual({ t: 'tp', c: 'terminalPreview:data', p: { type: 'resync', ptyId } })
    direct.onRetire(popout, 'replaced')
    expect(runtime.parts.views.hasRawTerminalViewSubscriber(ptyId)).toBe(false)
    const next = { ...popout, id: crypto.randomUUID() }
    direct.onAdmit(next, () => true)
    await connect(next)
    direct.onRetire(popout, 'closed')
    expect(runtime.parts.views.hasRawTerminalViewSubscriber(ptyId)).toBe(true)
    direct.onStream(next, { t: 'tp', c: 'terminalPreview:unsubscribe', p: { ptyId } })
    expect(runtime.parts.views.hasRawTerminalViewSubscriber(ptyId)).toBe(false)
    await connect(next)
    previews.dispose()
    expect(runtime.parts.views.hasRawTerminalViewSubscriber(ptyId)).toBe(false)
  } finally {
    previews.dispose()
    host.dispose()
  }
})

it('lists the restored shell when the backend receives an inventory request before handoff', async () => {
  const previous = getLocalPtyProvider()
  const startup = Promise.withResolvers<void>()
  const shell = { id: 'survivor', cwd: '', title: 'restored' }
  const restored = new LocalPtyProvider()
  restored.listProcesses = async () => [shell]
  try {
    setLocalPtyProvider(new LocalPtyProvider())
    const inventory = listProcessesWithHostScopeFromRuntimeController({
      options: { backendInventoryReady: startup.promise }
    })
    setLocalPtyProvider(restored)
    startup.resolve()
    expect((await inventory).processes).toContainEqual(shell)
  } finally {
    setLocalPtyProvider(previous)
  }
})

it.each(['restored', 'failed'])(
  'uses the settled provider for workspace removal when startup has %s',
  async (outcome) => {
    const previous = getLocalPtyProvider()
    const runtime = new OrcaRuntimeService(null, undefined, {
      getLocalProvider: getLocalPtyProvider
    })
    const worktreeId = 'repo::/checkout'
    const restored = new LocalPtyProvider()
    let live = true
    restored.listProcesses = async () =>
      live ? [{ id: `${worktreeId}@@survivor`, cwd: '/checkout', title: 'agent' }] : []
    restored.shutdown = async () => {
      live = false
    }
    const startup = startFirstWindowStartupServices({
      startDaemonPtyProvider: async () => {
        if (outcome === 'failed') {
          throw new Error('unavailable')
        }
        setLocalPtyProvider(restored)
      },
      startAgentHookServer: async () => {},
      onDaemonError: () => {},
      onAgentHookServerError: () => {}
    })
    try {
      setLocalPtyProvider(new LocalPtyProvider())
      void registerHeadlessPtyRuntime(
        runtime,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        startup
      )
      await runtime.parts.stops.removalPtys.stop(worktreeId)
      expect(live).toBe(outcome === 'failed')
    } finally {
      await startup.localPtyReady
      disposePtyIpc()
      setLocalPtyProvider(previous)
    }
  }
)

it('after a failed scan, only the restored project window can write to its surviving shell', async () => {
  const prevProvider = getLocalPtyProvider()
  const writes: [string, string][] = []
  const liveIds = new Set(['pty-second', 'pty-replaced'])
  class FakeDaemonProvider extends LocalPtyProvider {
    override hasPty(id: string): boolean {
      return liveIds.has(id)
    }
    override write(id: string, data: string): boolean {
      writes.push([id, data])
      return true
    }
  }
  const provider = new FakeDaemonProvider()
  const worktreeId = 'repo-1::/tmp/wt-1'
  const secondWindowKey = 'win-second'
  const leaf2 = crypto.randomUUID()
  const leafBad = crypto.randomUUID()
  const pane2 = `tab-2:${leaf2}`
  const paneBad = `tab-bad:${leafBad}`
  const baseSession = new Store({ serializedState: '{}' }).getWorkspaceSession()
  const now = 1_700_000_000_000
  const store = new Store({
    serializedState: JSON.stringify({
      workspaceSession: {
        ...baseSession,
        tabsByWorktree: {
          [worktreeId]: [
            {
              id: 'tab-2',
              ptyId: 'pty-second',
              worktreeId,
              title: 'shell-2',
              customTitle: null,
              color: null,
              sortOrder: 0,
              createdAt: now
            },
            {
              id: 'tab-bad',
              ptyId: 'pty-replaced',
              worktreeId,
              title: 'shell-bad',
              customTitle: null,
              color: null,
              sortOrder: 1,
              createdAt: now
            }
          ]
        },
        terminalLayoutsByTabId: {
          'tab-2': {
            root: { type: 'leaf', leafId: leaf2 },
            activeLeafId: leaf2,
            expandedLeafId: null,
            ptyIdsByLeafId: { [leaf2]: 'pty-second' }
          },
          'tab-bad': {
            root: { type: 'leaf', leafId: leafBad },
            activeLeafId: leafBad,
            expandedLeafId: null,
            ptyIdsByLeafId: { [leafBad]: 'pty-replaced' }
          }
        },
        terminalPtyIncarnationsByPaneKey: {
          [pane2]: 'shell-2',
          [paneBad]: 'shell-old'
        }
      }
    })
  })
  const runtime = new OrcaRuntimeService(store)
  const host = createBackendTerminalIpcHost()
  const main = document(1, 'main')
  const second = document(2, secondWindowKey)
  const signal = new AbortController().signal
  let rowsLoaded = false
  const writeFrom = (binding: BackendDocumentBinding, id: string, data: string) =>
    host.direct.invoke(binding, 'pty:writeAccepted', { id, data, inputKind: 'driving' }, signal)
  setLocalPtyProvider(provider)
  try {
    await registerHeadlessPtyRuntime(
      runtime,
      undefined,
      undefined,
      undefined,
      store,
      undefined,
      host.desktopTerminal
    )
    host.attachRuntime(runtime)
    runtime.parts.window.windowOwnership.setPorts({
      windows: {
        isLive: (k) => k === 'main' || k === secondWindowKey,
        isReady: (k) => k === 'main' || k === secondWindowKey,
        openWindow: () => false,
        waitUntilReady: async () => true,
        destroyWindow: () => {},
        closeWindow: () => {},
        focusWindow: () => false,
        requestRelease: async (_k, req) => ({ transferId: req.transferId, heldInput: {} }),
        notifyReleaseAborted: () => {},
        broadcastChanged: () => {},
        sendMoved: () => {},
        sendMoveFailed: () => {},
        getBounds: () => null,
        listRegisteredWindowKeys: () => ['main', secondWindowKey]
      },
      catalog: {
        waitForInitialRows: async () => {
          throw new Error('initial scan failed')
        },
        getMembershipInput: () => ({
          initialRowsAvailable: rowsLoaded,
          rows: rowsLoaded
            ? [
                {
                  id: worktreeId,
                  repoId: 'repo-1',
                  hostId: LOCAL_EXECUTION_HOST_ID,
                  path: '/tmp/wt-1',
                  head: 'abc',
                  branch: 'main',
                  isBare: false,
                  isMainWorktree: true,
                  displayName: 'wt-1',
                  comment: '',
                  linkedIssue: null,
                  linkedPR: null,
                  linkedLinearIssue: null,
                  isArchived: false,
                  isUnread: false,
                  isPinned: false,
                  sortOrder: 0,
                  lastActivityAt: now
                }
              ]
            : []
        }),
        getRestoreCatalogSnapshot: () => ({
          registeredProjects: new Set([projectIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo-1')]),
          existingFolderWorkspaces: new Set()
        }),
        hasProject: (_hostId, repoId) => repoId === 'repo-1',
        findWorkspaceRow: () => ({ exists: true, isArchived: false }),
        getMainActiveWorkspace: () => null,
        getMainActiveRepoId: () => null
      }
    })
    const ownership = runtime.parts.window.windowOwnership
    await ownership.beginRestore(
      Promise.resolve([
        {
          windowKey: secondWindowKey,
          kind: 'project',
          payload: {
            v: 1,
            claims: [{ kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: 'repo-1' }],
            view: { activeWorkspace: null, activeRepoId: null }
          }
        }
      ])
    )
    await ownership.finishRestore(new Set(['main', secondWindowKey]))
    expect(ownership.ownerOf(workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, worktreeId))).toBe('main')

    runtime.parts.registry.recordPtyWorktree('pty-second', worktreeId, {
      connected: true,
      incarnationId: 'shell-2',
      tabId: 'tab-2',
      paneKey: pane2
    })
    runtime.parts.registry.recordPtyWorktree('pty-replaced', worktreeId, {
      connected: true,
      incarnationId: 'shell-new',
      tabId: 'tab-bad',
      paneKey: paneBad
    })

    host.direct.onAdmit(main, () => true)
    host.desktopTerminal.onRuntimePtyAttached('pty-second', 'shell-2', provider)
    host.desktopTerminal.onRuntimePtyAttached('pty-replaced', 'shell-new', provider)
    ownership.settleOwners()

    await expect(writeFrom(main, 'pty-second', 'before-rows')).resolves.toBe(false)
    await ownership.reconcileMembershipNow()
    expect(ptyOwnership.has('pty-second')).toBe(false)
    host.direct.onAdmit(second, () => true)
    await expect(writeFrom(second, 'pty-second', 'before-rows')).resolves.toBe(false)
    ownership.freezeForQuit()
    rowsLoaded = true
    await ownership.reconcileMembershipNow()
    expect(ownership.ownerOf(workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, worktreeId))).toBe(
      secondWindowKey
    )

    await expect(writeFrom(second, 'pty-second', 'during-quit')).resolves.toBe(false)
    ownership.resumeAfterQuitAborted()
    await expect(writeFrom(main, 'pty-second', 'still-main')).resolves.toBe(false)
    await expect(writeFrom(second, 'pty-second', 'from-second')).resolves.toBe(true)
    await expect(writeFrom(second, 'pty-replaced', 'wrong-shell')).resolves.toBe(false)
    expect(ptyOwnership.has('pty-replaced')).toBe(false)
    expect(writes).toEqual([['pty-second', 'from-second']])

    // Saved-shell comparison itself: paneOfPty resolves, holder matches, only saved incarnation differs.
    const admitted: string[] = []
    ptyOwnership.delete('pty-second')
    ptyIncarnationById.delete('pty-second')
    const adopted = new BackendAdoptedPtys(
      runtime,
      store,
      {
        admitOwnership: (_rt, r) => admitted.push(r.id),
        resolveSavedPaneOwner: () => ({
          tabId: 'tab-2',
          ptyId: 'pty-second',
          incarnationId: 'shell-different'
        })
      },
      () => true
    )
    adopted.noteWindowsSettled()
    adopted.noteAttached('pty-second', 'shell-2', provider)
    expect(admitted).toEqual([])
    adopted.dispose()
  } finally {
    disposePtyIpc()
    host.dispose()
    setLocalPtyProvider(prevProvider)
    ptyOwnership.delete('pty-second')
    ptyOwnership.delete('pty-replaced')
    ptyIncarnationById.delete('pty-second')
    ptyIncarnationById.delete('pty-replaced')
  }
})

it('confines dashboard server controls to one attached terminal', () => {
  const preview = new BackendServerPreview('sub', 'shown')
  const frame = (opcode: TerminalStreamOpcode, streamId: number, terminal = 'shown') =>
    encodeTerminalStreamFrame({
      opcode,
      streamId,
      seq: 0,
      payload: encodeTerminalStreamJson({
        streamId: 1,
        terminal,
        client: { type: 'desktop', id: 'dashboard-preview:one' }
      })
    })
  const input = frame(TerminalStreamOpcode.Input, 1)
  expect(preview.control(input)).toBeNull()
  expect(preview.control(frame(TerminalStreamOpcode.Subscribe, 0, 'other'))).toBeNull()
  expect(preview.control(frame(TerminalStreamOpcode.Subscribe, 0))).toBeTruthy()
  expect(preview.control(frame(TerminalStreamOpcode.Subscribe, 0))).toBeNull()
  expect(preview.control(input)).toEqual(input)
  expect(preview.control(frame(TerminalStreamOpcode.Input, 2))).toBeNull()
  expect(preview.control(frame(TerminalStreamOpcode.ClaimViewport, 1))).toBeTruthy()
  expect(preview.control(frame(TerminalStreamOpcode.Resize, 1))).toBeTruthy()
  expect(preview.control(frame(TerminalStreamOpcode.SetOutputPaused, 1))).toBeNull()
  expect(preview.control(frame(TerminalStreamOpcode.SnapshotRequest, 2))).toBeNull()
  expect(preview.control(frame(TerminalStreamOpcode.Ack, 1))).toBeTruthy()
  expect(preview.control(frame(TerminalStreamOpcode.Unsubscribe, 1))).toBeTruthy()
  expect(preview.control(input)).toBeNull()
  expect(preview.control(frame(TerminalStreamOpcode.Subscribe, 0))).toBeNull()
})

it('rings for a live approval but not when a replacement core restores it', async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-approval-'))
  const paneKey = makePaneKey('tab', '11111111-1111-4111-8111-111111111111')
  paneKeyPtyId.set(paneKey, 'folder:demo@@pty')
  const bells: string[] = []
  try {
    for (const restarted of [false, true]) {
      const agentHookServer = new AgentHookServer()
      const host = createBackendTerminalIpcHost()
      const runtime = new OrcaRuntimeService(null, undefined, {
        onTerminalSideEffects: (batch) => {
          if (
            host.desktopTerminal.sendTerminalSideEffects(batch) &&
            batch.facts.some((fact) => fact.kind === 'bell')
          ) {
            bells.push(batch.ptyId)
          }
        }
      })
      const session = createPtyIpcSession({ runtime })
      wirePtyIpcSession(session)
      host.desktopTerminal.onInstalled(session)
      host.getSettings = () => ({ terminalMainSideEffectAuthority: false })
      host.direct.onAdmit(document(1, 'main'), () => restarted)
      const cleanups: BackendServiceCleanup[] = []
      try {
        const publish = backendAgentStatusPublisher(() => {}, host)(agentHookServer, (cleanup) =>
          cleanups.push(cleanup)
        )
        await agentHookServer.start({ userDataPath, env: 'production' })
        publish(runtime)
        if (restarted) {
          expect(agentHookServer.getStatusSnapshot()).toMatchObject([
            { state: 'blocked', restoredUnconfirmed: true }
          ])
          expect(bells).toEqual(['folder:demo@@pty'])
        }
        agentHookServer.ingestTerminalStatus({
          paneKey,
          payload: { agentType: 'droid', state: 'blocked', prompt: 'Review', toolName: 'Bash' }
        })
        if (!restarted) {
          expect(bells).toEqual([])
          host.direct.onAdmit(document(2, 'main'), () => true)
          expect(agentHookServer.flushStatusPersistSync()).toBe(true)
        }
        expect(bells).toEqual(['folder:demo@@pty'])
      } finally {
        for (const cleanup of cleanups.toReversed()) {
          await cleanup({ failed: false })
        }
        agentHookServer.stop()
        host.dispose()
      }
    }
  } finally {
    paneKeyPtyId.delete(paneKey)
    rmSync(userDataPath, { recursive: true, force: true })
  }
})
