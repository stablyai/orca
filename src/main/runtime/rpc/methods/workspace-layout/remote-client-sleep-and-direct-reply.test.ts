// R3-2 & R3-3 re-review follow-up tests:
// - R3-2: desktop pane sleep publishes status: 'sleeping' on remote layout.subscribe and startPane wakes it.
// - R3-3: real production applyRemoteDirectCommand chain (no mock on applyClient) preserves upstream frameSeq.

import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../../../../shared/window-ownership/window-claims'
import {
  LAYOUT_INTENTS_RUNTIME_CAPABILITY,
  LAYOUT_REMOTE_CLIENT_CAPABILITY
} from '../../../../../shared/workspace-layout/published-layout/layout-intents-capability'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { applyWorkspaceLayoutRecordChange } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import {
  readWorkspaceLayoutStreamFrame,
  type WorkspaceLayoutStreamFrame
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import {
  LEAF_A,
  PTY_A,
  REPO,
  TAB_ID,
  WORKTREE_ID,
  setupMainOwnedWorkspace
} from '../../../terminal/layout/main-owned-workspace-runtime-fixture'
import { committingSpawn } from '../../../terminal/layout/bind-first-pane.test-fixture'
import {
  eraseRpcMethods,
  isStreamingMethod,
  type RpcContext,
  type RpcMethod,
  type RpcStreamingMethod
} from '../../core'
import { LAYOUT_APPLY_METHODS, WORKSPACE_LAYOUT_METHODS } from './workspace-layout'

vi.mock('../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const WS = WORKTREE_ID

const ApplyReply = z.looseObject({
  ok: z.boolean(),
  code: z.string().optional(),
  frameSeq: z.number().int().optional()
})

function streamingMethod(name: string): RpcStreamingMethod {
  const found = eraseRpcMethods(WORKSPACE_LAYOUT_METHODS).find((m) => m.name === name)
  if (!found || !isStreamingMethod(found)) {
    throw new Error(`missing streaming method: ${name}`)
  }
  return found
}

function unaryMethod(methods: readonly RpcMethod[], name: string): RpcMethod {
  const found = methods.find((m) => m.name === name)
  if (!found || isStreamingMethod(found)) {
    throw new Error(`missing unary method: ${name}`)
  }
  return found
}

function makeContext(
  runtime: unknown,
  opts: { connectionId?: string; windowKey?: string; signal?: AbortSignal } = {}
): RpcContext {
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test runtime context.
    runtime: runtime as RpcContext['runtime'],
    connectionId: opts.connectionId ?? 'conn-r3',
    windowKey: opts.windowKey,
    signal: opts.signal ?? new AbortController().signal
  }
}

function pushFrame(frames: WorkspaceLayoutStreamFrame[], raw: unknown): void {
  const parsed = readWorkspaceLayoutStreamFrame(raw)
  if (!parsed) {
    throw new Error(`invalid layout frame: ${JSON.stringify(raw)}`)
  }
  frames.push(parsed)
}

function foldStream(
  frames: readonly WorkspaceLayoutStreamFrame[]
): Map<string, PublishedWorkspaceLayout> {
  const map = new Map<string, PublishedWorkspaceLayout>()
  for (const frame of frames) {
    if (frame.type === 'snapshot') {
      map.clear()
      for (const entry of frame.workspaces) {
        map.set(entry.key, entry.layout)
      }
    } else if (frame.type === 'records') {
      for (const change of frame.workspaces) {
        const next = applyWorkspaceLayoutRecordChange(map.get(change.key), change)
        if (next) {
          map.set(change.key, next)
        } else {
          map.delete(change.key)
        }
      }
    }
  }
  return map
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

describe('layout.remoteClient.v1 R3 follow-ups', () => {
  it('R3-2: publishes pane status sleeping on remote layout.subscribe after desktop pane sleep and wakes it on startPane', async () => {
    const fixture = await setupMainOwnedWorkspace()
    const live = new Set<string>([PTY_A])
    const resolved = { id: WS, repoId: REPO.id, path: '/workspace', connectionId: null }
    Object.assign(fixture.runtime, {
      resolveWorkspaceSelector: async () => resolved,
      getResolvedWorktreeMap: async () => new Map([[WS, resolved]]),
      refreshPtyWorktreeRecordsFromController: async () => new Set(live),
      resolveTerminalWorkspaceLaunchScope: vi.fn(async () => ({
        id: WS,
        path: '/workspace',
        connectionId: null,
        repo: REPO,
        folderWorkspace: null
      }))
    })
    const spawn = vi.fn(async () => {
      live.add('pty-woken-1')
      return { id: 'pty-woken-1' }
    })
    fixture.runtime.setPtyController({
      spawn: committingSpawn(fixture.runtime, spawn),
      write: () => true,
      kill: () => true,
      stopAndWait: async (ptyId: string) => {
        live.delete(ptyId)
        await fixture.runtime.onPtyExit(ptyId, 0)
        return true
      },
      getForegroundProcess: async () => null
    })

    const applyMethod = unaryMethod(eraseRpcMethods(LAYOUT_APPLY_METHODS), 'layout.apply')
    const subscribe = streamingMethod('layout.subscribe')
    const frames: WorkspaceLayoutStreamFrame[] = []
    const ac = new AbortController()
    const subDone = subscribe.handler(
      { workspaces: 'all' },
      makeContext(fixture.runtime, { connectionId: 'remote-sleep-test', signal: ac.signal }),
      (raw) => pushFrame(frames, raw)
    )
    await flushMicrotasks()

    const initialPane = foldStream(frames)
      .get(WS)
      ?.tabs.find((t) => t.id === TAB_ID)
      ?.terminal?.panes.find((p) => p.leafId === LEAF_A)
    expect(initialPane?.ptyId).toBe(PTY_A)
    expect(initialPane?.terminalHandle).toBe(fixture.handleOf(PTY_A))

    // Simulate desktop pane-level hibernation: stopExact (keepHistory: true), then non-recordOnly sleep with resume record.
    const stopResult = await fixture.runtime.stopExactTerminalsForWorktree(`id:${WS}`, [PTY_A], {
      keepHistory: true,
      targetOnly: true
    })
    expect(stopResult.postStopVerified).toBe(true)
    const paneKeyA = `${TAB_ID}:${LEAF_A}`
    const sleepReply = ApplyReply.parse(
      await applyMethod.handler(
        {
          command: {
            type: 'sleep',
            workspace: WS,
            tabId: TAB_ID,
            paneKeys: [paneKeyA],
            records: [
              {
                paneKey: paneKeyA,
                worktreeId: WS,
                tabId: TAB_ID,
                agent: 'codex',
                providerSession: { key: 'session_id', id: 'sess-r3-2' },
                origin: 'worktree-sleep',
                state: 'idle'
              }
            ]
          }
        },
        makeContext(fixture.runtime, { connectionId: 'remote-sleep-test' })
      )
    )
    expect(sleepReply.ok).toBe(true)
    await flushMicrotasks()

    // Server layout.subscribe must publish status: 'sleeping' and withhold terminalHandle.
    const sleptPane = foldStream(frames)
      .get(WS)
      ?.tabs.find((t) => t.id === TAB_ID)
      ?.terminal?.panes.find((p) => p.leafId === LEAF_A)
    expect(sleptPane?.status).toBe('sleeping')
    expect(sleptPane?.terminalHandle).toBeUndefined()
    expect(fixture.session().sleepingAgentSessionsByPaneKey?.[paneKeyA]?.providerSession?.id).toBe(
      'sess-r3-2'
    )

    // Sending startPane on the sleeping pane wakes it via the restored-pane starter and clears sleeping.
    const startReply = ApplyReply.parse(
      await applyMethod.handler(
        {
          command: {
            type: 'startPane',
            workspace: WS,
            tabId: TAB_ID,
            paneKey: paneKeyA
          }
        },
        makeContext(fixture.runtime, { connectionId: 'remote-sleep-test' })
      )
    )
    expect(startReply.ok).toBe(true)
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(1))
    await flushMicrotasks()

    const wokenPane = foldStream(frames)
      .get(WS)
      ?.tabs.find((t) => t.id === TAB_ID)
      ?.terminal?.panes.find((p) => p.leafId === LEAF_A)
    expect(wokenPane?.status).not.toBe('sleeping')
    expect(wokenPane?.ptyId).toBe('pty-woken-1')
    expect(wokenPane?.terminalHandle).toBe(fixture.handleOf('pty-woken-1'))

    ac.abort()
    await subDone
  })

  it('R3-3: preserves upstream frameSeq through the real applyRemoteDirectCommand chain without mocking applyClient', async () => {
    const fixture = await setupMainOwnedWorkspace()
    const applyMethod = unaryMethod(eraseRpcMethods(LAYOUT_APPLY_METHODS), 'layout.apply')
    const subscribe = streamingMethod('layout.subscribe')
    const frames: WorkspaceLayoutStreamFrame[] = []
    const ac = new AbortController()
    const subDone = subscribe.handler(
      { workspaces: 'all' },
      makeContext(fixture.runtime, { windowKey: 'main', signal: ac.signal }),
      (raw) => pushFrame(frames, raw)
    )
    await flushMicrotasks()

    // Advance local window seq to 5 so we prove upstream seqs BOTH below (2) and above (9) local seq survive intact.
    for (let i = 1; i <= 4; i += 1) {
      await applyMethod.handler(
        {
          command: {
            type: 'renameTab',
            workspace: WS,
            tabId: TAB_ID,
            kind: 'custom',
            title: `Advance ${i}`
          }
        },
        makeContext(fixture.runtime, { windowKey: 'main' })
      )
    }

    const remoteEnvId = 'env-r3-3'
    const remoteWs = 'repo-remote::/ws-r3-3'
    const remoteHostId = toRuntimeExecutionHostId(remoteEnvId)
    let transportServerSeq = 2
    const upstreamRef: { emit: ((frame: WorkspaceLayoutStreamFrame) => void) | null } = {
      emit: null
    }
    const detachTransport = fixture.runtime.remoteServerLayouts!.attachTransport({
      onStatusChanged: () => () => {},
      getInitialStatuses: () => [],
      getStatus: () => null,
      subscribeLayout: async (_envId, callbacks) => {
        upstreamRef.emit = (frame) =>
          callbacks.onResponse({
            id: 'sub',
            ok: true,
            result: frame,
            _meta: { runtimeId: 'rt-r3-3' }
          })
        return {
          close: () => {
            upstreamRef.emit = null
          }
        }
      },
      applyLayout: async () => ({
        ok: true,
        result: { groupId: 'g-srv-direct' },
        frameSeq: transportServerSeq
      })
    })
    const resolveSpy = vi
      .spyOn(fixture.runtime, 'resolveWorkspaceIdentity')
      .mockImplementation((key) =>
        key === remoteWs
          ? workspaceIdentityOf(remoteHostId, remoteWs)
          : workspaceIdentityOf('local', key)
      )
    try {
      fixture.runtime.remoteServerLayouts!.handleStatus({
        environmentId: remoteEnvId,
        pairingRevision: 1,
        sequence: 1,
        checkedAt: 1,
        verification: 'verified',
        transport: 'ready',
        status: {
          runtimeId: 'rt-r3-3',
          capabilities: [LAYOUT_INTENTS_RUNTIME_CAPABILITY, LAYOUT_REMOTE_CLIENT_CAPABILITY],
          rendererGraphEpoch: 0,
          graphStatus: 'ready',
          authoritativeWindowId: 1,
          liveTabCount: 0,
          liveLeafCount: 0
        }
      })
      upstreamRef.emit?.({
        type: 'snapshot',
        epoch: 'ep-r3-3',
        seq: 1,
        workspaces: [
          {
            key: remoteWs,
            layout: {
              worktreeId: remoteWs,
              groups: [{ id: 'g-remote-1', tabIds: ['srv-tab-1'] }],
              tabs: [
                {
                  id: 'srv-tab-1',
                  kind: 'terminal',
                  entityId: 'srv-tab-1',
                  executionHostId: 'local',
                  createdAt: 1,
                  customTitle: null,
                  color: null,
                  terminal: {
                    root: { type: 'leaf', leafId: LEAF_A },
                    panes: [{ leafId: LEAF_A }]
                  }
                }
              ],
              editorFiles: [],
              browserTabs: []
            }
          }
        ]
      })

      // Fails immediately if tagUpstreamReplyFrameSeq is removed from applyRemoteDirectCommand.
      const directBelow = await applyMethod.handler(
        {
          command: {
            type: 'createEmptyGroup',
            workspace: remoteWs,
            groupId: 'g-srv-direct',
            split: { besideGroupId: 'g-remote-1', direction: 'right' }
          }
        },
        makeContext(fixture.runtime, { windowKey: 'main' })
      )
      expect(directBelow).toMatchObject({ ok: true, frameSeq: 2 })

      transportServerSeq = 9
      const directAbove = await applyMethod.handler(
        {
          command: {
            type: 'createEmptyGroup',
            workspace: remoteWs,
            groupId: 'g-srv-direct-2',
            split: { besideGroupId: 'g-remote-1', direction: 'right' }
          }
        },
        makeContext(fixture.runtime, { windowKey: 'main' })
      )
      expect(directAbove).toMatchObject({ ok: true, frameSeq: 9 })
    } finally {
      resolveSpy.mockRestore()
      detachTransport()
      fixture.runtime.remoteServerLayouts!.forgetEnvironment(remoteEnvId)
    }
    ac.abort()
    await subDone
  })
})
