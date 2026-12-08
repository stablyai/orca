import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import {
  buildFreshSessionRefsForSession,
  cachedSessionRefsForSession
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-ties'
import { rowShareRef } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import { hasPendingSessionPatchDeltaFor } from '../../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import { closeTestStores, createStore, testState } from '../../persistence-test-harness'
import {
  fleet,
  leaf
} from '../../terminal-topology/pane-admission/pane-admission-slice.test-fixture'

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
  'scoped setLocalWorkspaceSession / setHostWorkspaceSession delta lineage',
  () => {
    beforeEach(() => {
      testState.dir = mkdtempSync(join(tmpdir(), 'orca-session-pub-delta-'))
    })

    afterEach(async () => {
      await closeTestStores()
      rmSync(testState.dir, { recursive: true, force: true })
    })

    it('preserves cachedSessionRefs delta lineage across scoped terminalLayoutsByTabId saves on local and remote hosts', () => {
      const store = createStore()
      const seed = fleet()
      store.setWorkspaceSession(seed)
      const initial = store.getWorkspaceSession()
      // Seed cachedSessionRefs on the stored local session.
      expect(cachedSessionRefsForSession(initial, 'local')).not.toBeNull()

      const leafA = leaf(3)
      const leafB = leaf(901)
      store.patchWorkspaceSession(
        {
          terminalLayoutsByTabId: {
            ...initial.terminalLayoutsByTabId,
            t3: {
              root: {
                type: 'split',
                direction: 'vertical',
                ratio: 0.5,
                first: { type: 'leaf', leafId: leafA },
                second: { type: 'leaf', leafId: leafB }
              },
              activeLeafId: leafB,
              expandedLeafId: null,
              ptyIdsByLeafId: initial.terminalLayoutsByTabId.t3?.ptyIdsByLeafId ?? {}
            }
          }
        },
        undefined,
        // Matches windowWrittenWorkspaces when a window save updates terminalLayoutsByTabId.
        { workspaces: new Set(), refs: new Set([rowShareRef('t3')]) }
      )
      const afterLocal = store.getWorkspaceSession()
      expect(hasPendingSessionPatchDeltaFor(afterLocal)).toBe(true)
      const cached = cachedSessionRefsForSession(afterLocal, 'local')
      const fresh = buildFreshSessionRefsForSession(afterLocal)
      expect(cached).not.toBeNull()
      expect(fresh).not.toBeNull()
      expect([...cached!.refs.entries()].sort()).toEqual([...fresh!.entries()].sort())

      // Remote host partition preserves delta lineage on scoped terminalLayoutsByTabId saves too.
      const remoteHost = 'ssh:host-1'
      store.setWorkspaceSession(seed, remoteHost)
      const remoteInitial = store.getWorkspaceSession(remoteHost)
      expect(cachedSessionRefsForSession(remoteInitial, remoteHost)).not.toBeNull()

      store.patchWorkspaceSession(
        {
          terminalLayoutsByTabId: {
            ...remoteInitial.terminalLayoutsByTabId,
            t3: {
              root: { type: 'leaf', leafId: leafA },
              activeLeafId: leafA,
              expandedLeafId: null
            }
          }
        },
        remoteHost,
        { workspaces: new Set(), refs: new Set([rowShareRef('t3')]) }
      )
      const afterRemote = store.getWorkspaceSession(remoteHost)
      expect(hasPendingSessionPatchDeltaFor(afterRemote)).toBe(true)
      const remoteCached = cachedSessionRefsForSession(afterRemote, remoteHost)
      const remoteFresh = buildFreshSessionRefsForSession(afterRemote)
      expect(remoteCached).not.toBeNull()
      expect(remoteFresh).not.toBeNull()
      expect([...remoteCached!.refs.entries()].sort()).toEqual([...remoteFresh!.entries()].sort())
    })
  }
)
