// PR 4 follow-up renderer tests: R4-1 (wait for main freeze confirmation / broadcast before local freeze),
// R4-2 (patches never carry draftsInitialized), and cleanKeysOnInit (initial sync clears stale migrated drafts).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  pureClientDraftTabKey,
  type PureClientDesktopOverlayPatch
} from '../../../../../shared/workspace-session/pure-client-desktop-overlay'
import {
  isPureClientPartitionFrozenHost,
  resetPureClientPartitionFrozenForTests
} from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import {
  createPureClientDesktopOverlaySync,
  createPureClientFreezeController
} from './pure-client-desktop-overlay-sync'

vi.mock('../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const ENV = 'env-followup-rend'
const HOST = toRuntimeExecutionHostId(ENV)
const WT = 'repo::/srv/ws-1'

const flushMicrotasks = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
}

describe('pure-client desktop overlay sync & freeze controller (R4-1, R4-2, cleanKeysOnInit)', () => {
  beforeEach(() => {
    resetPureClientPartitionFrozenForTests()
  })

  afterEach(() => {
    resetPureClientPartitionFrozenForTests()
    vi.unstubAllGlobals()
  })

  it('R4-1: stays unfrozen locally while main reports false (sibling window pending) and freezes + flushes on main broadcast', async () => {
    const store = createTestStore()
    store.setState({
      openFiles: [
        {
          id: 'f-1',
          filePath: '/srv/ws-1/note.md',
          relativePath: 'note.md',
          worktreeId: WT,
          language: 'markdown',
          isDirty: true,
          mode: 'edit',
          runtimeEnvironmentId: ENV
        }
      ],
      editorDrafts: { 'f-1': 'typed while sibling pending' }
    })

    const savedPatches: { envId: string; patch: PureClientDesktopOverlayPatch }[] = []
    let freezeListener: ((event: { environmentId: string; frozen: boolean }) => void) | null = null
    const setFrozenCalls: [string, boolean][] = []

    vi.stubGlobal('window', {
      api: {
        session: {
          setPureClientFrozen: async (envId: string, frozen: boolean) => {
            setFrozenCalls.push([envId, frozen])
            // Main still waits on another window's handover.
            return false
          },
          onPureClientFrozenChanged: (
            cb: (event: { environmentId: string; frozen: boolean }) => void
          ) => {
            freezeListener = cb
            return () => {
              freezeListener = null
            }
          },
          savePureClientDesktopOverlay: async (
            envId: string,
            patch: PureClientDesktopOverlayPatch
          ) => {
            savedPatches.push({ envId, patch })
          }
        }
      }
    })

    const controller = createPureClientFreezeController(ENV, true, () => store.getState())
    controller.settle(true, false)
    await flushMicrotasks()

    // Renderer MUST stay unfrozen so normal runtime:* persistence keeps saving drafts until main freezes.
    expect(setFrozenCalls).toEqual([[ENV, true]])
    expect(isPureClientPartitionFrozenHost(HOST)).toBe(false)
    expect(savedPatches).toEqual([])

    // Once sibling settles, main broadcasts frozen: true -> renderer freezes locally and flushes overlay.
    expect(freezeListener).not.toBeNull()
    freezeListener!({ environmentId: ENV, frozen: true })
    expect(isPureClientPartitionFrozenHost(HOST)).toBe(true)
    expect(savedPatches).toHaveLength(1)
    const key1 = pureClientDraftTabKey(WT, '/srv/ws-1/note.md')
    expect(savedPatches[0]?.patch.draftsSet?.[key1]?.dirtyDraftContent).toBe(
      'typed while sibling pending'
    )

    // Main lifting freeze via broadcast unfreezes locally as well.
    freezeListener!({ environmentId: ENV, frozen: false })
    expect(isPureClientPartitionFrozenHost(HOST)).toBe(false)

    controller.close(false)
  })

  it('cleanKeysOnInit + R4-2: emits draftsRemove for clean open files on initial sync without setting draftsInitialized', () => {
    const store = createTestStore()
    const sent: { envId: string; patch: PureClientDesktopOverlayPatch }[] = []
    const sync = createPureClientDesktopOverlaySync(ENV, {
      debounceMs: 0,
      sendPatch: (envId, patch) => sent.push({ envId, patch })
    })

    const cleanFile = {
      id: 'f-clean',
      filePath: '/srv/ws-1/clean.ts',
      relativePath: 'clean.ts',
      worktreeId: WT,
      language: 'typescript',
      isDirty: false,
      mode: 'edit' as const,
      runtimeEnvironmentId: ENV
    }
    const dirtyFile = {
      id: 'f-dirty',
      filePath: '/srv/ws-1/dirty.ts',
      relativePath: 'dirty.ts',
      worktreeId: WT,
      language: 'typescript',
      isDirty: true,
      mode: 'edit' as const,
      runtimeEnvironmentId: ENV
    }
    store.setState({
      openFiles: [cleanFile, dirtyFile],
      editorDrafts: { 'f-dirty': 'unsaved text' }
    })

    // Initial sync must emit draftsRemove for clean.ts (clearing any stale migrated draft) and draftsSet for dirty.ts.
    sync.sync(store.getState(), true)
    expect(sent).toHaveLength(1)
    const patch = sent[0]!.patch
    expect(patch.draftsRemove).toEqual([pureClientDraftTabKey(WT, cleanFile.filePath)])
    expect(
      patch.draftsSet?.[pureClientDraftTabKey(WT, dirtyFile.filePath)]?.dirtyDraftContent
    ).toBe('unsaved text')
    expect('draftsInitialized' in patch).toBe(false)

    // Subsequent sync with unchanged state emits nothing (cleanKeysOnInit only runs once).
    sent.length = 0
    sync.sync(store.getState(), true)
    expect(sent).toEqual([])
    sync.dispose()
  })
})
