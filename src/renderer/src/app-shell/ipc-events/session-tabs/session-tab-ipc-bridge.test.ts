// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { notifyHostOfMirroredEditorClose } from '@/runtime/web-session-tabs-sync/closing/close-mirrored-editor-tab'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import {
  closeWebRuntimeSessionTab,
  replayWebSessionTabCloses
} from '@/runtime/web-session-tabs-sync/actions/web-runtime-session-tab-lifecycle'
import { appPairedTerminalTabCloseIntentStore } from '@/runtime/web-session-tabs-sync/closing/paired-terminal-tab-close-intent-store'
import { takeDueWebSessionCloseReplays } from '@/runtime/web-session-tabs-sync/closing/web-session-close-replay'
import { pairedTerminalTabCloseIntentSchema } from '#shared/workspace-layout/terminal-surfaces/paired-terminal-tab-close-intent'
import { drawTabsFromMain } from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import type {
  SessionTabCloseConsent,
  SessionTabCloseRequest,
  SessionTabCloseResponse
} from '../../../../../shared/workspace-layout/client-views/session-tab-close'
import { useAppStore } from '@/store/index'
import { registerSessionTabIpcBridge } from './session-tab-ipc-bridge'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply({
    ...(await importOriginal<typeof RuntimeRpcCallModule>()),
    callRuntimeRpc: vi.fn().mockResolvedValue({ ok: true })
  })
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

const WT = 'wt-1'
const notes = {
  filePath: '/repo/notes.txt',
  relativePath: 'notes.txt',
  worktreeId: WT,
  language: 'plaintext',
  mode: 'edit' as const
}

afterEach(() => {
  vi.useRealTimers()
  clearRuntimeCompatibilityCache()
  replaceRuntimeEnvironmentRevisions([])
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('rechecks remote drafts when replaying pin confirmation and requires separate discard consent', async () => {
  const environmentId = 'paired-editor-host'
  const replayErrors: (string | undefined)[] = []
  let connected = true
  let replaying = false
  const listeners: ((request: SessionTabCloseRequest) => void)[] = []
  const responses: SessionTabCloseResponse[] = []
  vi.stubGlobal('api', {
    ...window.api,
    runtimeEnvironments: {
      call: async (request: {
        method: string
        params: SessionTabCloseConsent & { tabId: string }
      }) => {
        const status = createCompatibleRuntimeStatusResponse()
        if (request.method === 'status.get') {
          return status
        }
        if (request.method === 'session.tabs.list') {
          return {
            ok: false,
            error: { code: 'tab_not_found', message: 'tab_not_found' },
            _meta: status._meta
          }
        }
        expect(request.method).toBe('session.tabs.close')
        if (!connected) {
          throw new Error('connection interrupted before delivery')
        }
        const error = await close(request.params.tabId, request.params)
        const code = error === 'session_tab_not_found' ? 'tab_not_found' : error
        replayErrors.push(error)
        return error
          ? { ok: false, error: { code, message: error }, _meta: status._meta }
          : { ok: true, result: { closed: true }, _meta: status._meta }
      }
    },
    ui: {
      onCloseSessionTab: () => () => {},
      onSessionTabCloseRequest: (listener: (request: SessionTabCloseRequest) => void) => {
        listeners.push(listener)
        return () => {}
      },
      onMoveSessionTab: () => () => {},
      respondSessionTabClose: (response: SessionTabCloseResponse) => responses.push(response)
    }
  })
  registerSessionTabIpcBridge([])
  const drawn = await drawTabsFromMain(useAppStore)
  const close = async (
    tabId: string,
    consent?: SessionTabCloseConsent
  ): Promise<string | undefined> => {
    listeners[0]?.({ requestId: tabId, tabId, worktreeId: WT, ...consent })
    if (!replaying) {
      await drawn.settle()
    }
    return responses.pop()?.error
  }
  const tabIds = (): string[] =>
    (useAppStore.getState().unifiedTabsByWorktree[WT] ?? []).map((tab) => tab.id)

  void useAppStore.getState().openFile(notes)
  await drawn.settle()
  const groupId = useAppStore.getState().groupsByWorktree[WT]?.[0]?.id ?? ''
  const targetGroupId = useAppStore.getState().createEmptySplitGroup(WT, groupId, 'right') ?? ''
  await drawn.settle()
  void useAppStore.getState().openFile(notes, { targetGroupId })
  await drawn.settle()
  const [first = '', second = ''] = tabIds()
  const fileId = useAppStore.getState().openFiles[0]?.id ?? ''
  useAppStore.getState().setEditorDraft(fileId, 'typed, not saved')
  useAppStore.getState().markFileDirty(fileId, true)
  await drawn.settle()

  expect(await close(second)).toBeUndefined()
  expect(tabIds()).toEqual([first])

  expect(await close(first)).toBe('editor_tab_has_unsaved_draft')
  expect(tabIds()).toEqual([first])
  expect(useAppStore.getState().editorDrafts[fileId]).toBe('typed, not saved')

  useAppStore.getState().pinTab(first)
  await drawn.settle()
  expect(await close(first, { force: true, pinConfirmed: false })).toBe('session_tab_close_pinned')
  expect(useAppStore.getState().pinnedTabCloseConfirm).toBeNull()
  // These intents were recorded on the client before it saw the host's new draft.
  const intentStore = appPairedTerminalTabCloseIntentStore
  connected = false
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const holdClose = (tabId: string, consent: SessionTabCloseConsent) =>
    closeWebRuntimeSessionTab({ tabId, worktreeId: WT, environmentId, reason: 'user', ...consent })
  await expect(holdClose(first, { pinConfirmed: true })).resolves.toBe('failed')
  await expect(holdClose(second, { pinConfirmed: false, force: true })).resolves.toBe('failed')
  connected = true
  replaying = true
  const persisted = (intentStore.getIntents()?.[environmentId] ?? []).map((intent) =>
    pairedTerminalTabCloseIntentSchema.parse(JSON.parse(JSON.stringify(intent)))
  )
  useAppStore.setState({
    pairedTerminalTabCloseIntentsByEnvironment: { [environmentId]: persisted }
  })
  const due = () =>
    takeDueWebSessionCloseReplays(intentStore, environmentId, WT, new Set([first, second]))
  const replays = due()
  expect(replays[1]).toMatchObject({ pinConfirmed: false, force: true })
  await replayWebSessionTabCloses(environmentId, replays)
  expect(replayErrors).toEqual(['editor_tab_has_unsaved_draft', 'session_tab_not_found'])
  expect(useAppStore.getState().editorDrafts[fileId]).toBe('typed, not saved')

  expect(await close(first, { force: true, pinConfirmed: true })).toBeUndefined()
  const settled = drawn.settle()
  await vi.advanceTimersByTimeAsync(20)
  await settled
  expect(tabIds()).toEqual([])
  await replayWebSessionTabCloses(environmentId, due())
  expect(intentStore.getIntents()?.[environmentId]).toBeUndefined()
  vi.clearAllTimers()
  drawn.close()
})

it.each(['re-paired', 'downgraded'])(
  'fences a mirrored editor close against a %s host',
  async (transition) => {
    const environmentId = 'editor-pairing'
    const modern = createCompatibleRuntimeStatusResponse('modern')
    const older = createCompatibleRuntimeStatusResponse('older')
    older.result.capabilities = ['session-tabs.close-force.v1']
    let revision = 1
    let status = modern
    let process = modern
    let pinned = true
    let replacedHostTabOpen = true
    const pair = (next: number) => {
      revision = next
      replaceRuntimeEnvironmentRevisions([
        { id: environmentId, createdAt: 1, pairingRevision: next }
      ])
    }
    pair(1)
    vi.stubGlobal('api', {
      ...window.api,
      runtimeEnvironments: {
        call: async (request: {
          method: string
          expectedEnvironmentPairingRevision?: number
          expectedEnvironmentRuntimeId?: string
          params?: SessionTabCloseConsent
        }) => {
          const fail = (code: string) => ({
            ok: false,
            error: { code, message: code },
            _meta: process._meta
          })
          if (
            request.expectedEnvironmentPairingRevision !== undefined &&
            request.expectedEnvironmentPairingRevision !== revision
          ) {
            return fail('runtime_environment_changed')
          }
          if (request.method === 'status.get') {
            return status
          }
          if (request.method === 'session.tabs.list') {
            return fail('tab_not_found')
          }
          if (
            request.expectedEnvironmentRuntimeId &&
            request.expectedEnvironmentRuntimeId !== process.result.runtimeId
          ) {
            return fail('runtime_environment_changed')
          }
          if (revision === 2 && process === modern) {
            replacedHostTabOpen = false
          }
          if (process === older && request.params?.force) {
            // An old parser strips the unknown pinConfirmed field and uses force for both permissions.
            pinned = false
            return { ok: true, result: { closed: true }, _meta: process._meta }
          }
          return fail('session_tab_close_pinned')
        }
      }
    })
    const drawn = await drawTabsFromMain(useAppStore)
    useAppStore.getState().openFile(notes)
    await drawn.settle()
    const state = useAppStore.getState()
    const file = state.openFiles[0]!
    const mirrored = {
      ...state,
      openFiles: [
        { ...file, runtimeEnvironmentId: environmentId, mirroredFromRuntimeSession: true }
      ]
    }
    try {
      if (transition === 're-paired') {
        expect(
          notifyHostOfMirroredEditorClose(mirrored, WT, file.id, undefined, { pinConfirmed: true })
        ).toBe(true)
        pair(2)
        await drawn.settle()
        expect(replacedHostTabOpen).toBe(true)
        return
      }

      process = older
      const close = () =>
        closeWebRuntimeSessionTab({
          worktreeId: WT,
          tabId: state.unifiedTabsByWorktree[WT]![0]!.id,
          environmentId,
          reason: 'user',
          force: true,
          pinConfirmed: false
        })
      await expect(close()).resolves.toBe('failed')
      expect(pinned).toBe(true)
      clearRuntimeCompatibilityCache()
      status = older
      await expect(close()).resolves.toBe('failed')
      expect(pinned).toBe(true)
    } finally {
      drawn.close()
    }
  }
)
