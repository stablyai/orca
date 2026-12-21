// @orca-isolated-worker -- Suite hooks own the temporary SQL worker bundle.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import {
  hostTestAttachParams,
  hostTestOperationId
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../../persistence/persistence-test-harness'
import type { StructuredWorktreeSweepRuntime } from '../../../runtime/workspaces/removal/structured-session-worktree-teardown'
import { getLocalWorktreeScanGeneration } from '../../../workspaces/catalog/local-worktree-scan-generation'
import { pruneMetadataMissingFromAuthoritativeLocalScan } from './authoritative-local-worktree-metadata-pruning'

let rig: QueuedMessageTestRig | null = null

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-auth-prune-tabs-'))
  setStructuredAgentSessionHost(null)
})

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = null
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

async function seedDetachedTab(chat: QueuedMessageTestRig, sessionId: string, workspaceId: string) {
  await chat.host.attach(
    QUEUED_RIG_CALLER,
    hostTestAttachParams(null, {
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId,
        workspaceKind: 'git-worktree'
      },
      envelope: {
        sessionId,
        clientOperationId: hostTestOperationId(),
        expectedRuntimeFence: null,
        payloadFingerprint: ''
      }
    })
  )
  await chat.host.close(sessionId, 'evict')
  await chat.host.setSessionTabVisibility(sessionId, true)
}

it('retires detached chat tabs on missing or prunable local worktrees while preserving records, live, and protected worktrees', async () => {
  const repo = makeRepo({ id: 'repo-1', path: '/repo' })
  const deletedId = 'repo-1::/repo-wt/deleted'
  const prunableId = 'repo-1::/repo-wt/prunable'
  const archivedId = 'repo-1::/repo-wt/archived'
  const activeId = 'repo-1::/repo-wt/active'
  const existingId = 'repo-1::/repo-wt/still-on-disk'
  const liveId = 'repo-1::/repo-wt/live-worker'

  const store = createStore()
  store.addRepo(repo)
  store.setWorktreeMeta(hostWorktreeTarget({ id: archivedId, hostId: 'local' }), {
    isArchived: true
  })
  store.setWorkspaceSession({ ...getDefaultWorkspaceSession(), activeWorktreeId: activeId })

  rig = await createQueuedMessageTestRig({
    sessionId: 'sess-live',
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: liveId,
      workspaceKind: 'git-worktree'
    }
  })
  await rig.host.setSessionTabVisibility('sess-live', true)
  await seedDetachedTab(rig, 'sess-deleted', deletedId)
  await seedDetachedTab(rig, 'sess-prunable', prunableId)
  await seedDetachedTab(rig, 'sess-archived', archivedId)
  await seedDetachedTab(rig, 'sess-active', activeId)
  await seedDetachedTab(rig, 'sess-existing', existingId)
  setStructuredAgentSessionHost(rig.host)

  const retiredSnapshots: string[] = []
  const chatStore = rig.store
  const runtime: StructuredWorktreeSweepRuntime = {
    currentLocalStructuredSessionPresentation: (sessionId) => {
      const record = chatStore.getConversation(sessionId)
      return record ? { tabId: `tab-${sessionId}`, worktreeId: record.location.workspaceId } : null
    },
    captureStructuredAgentSessionPresentation: (sessionId) => {
      const record = chatStore.getConversation(sessionId)
      return {
        raw: record ? { tabId: `tab-${sessionId}`, worktreeId: record.location.workspaceId } : null,
        saved: []
      }
    },
    retireStructuredAgentSessionTabFromSnapshot: (sessionId) => {
      retiredSnapshots.push(sessionId)
      return true
    },
    removeCapturedStructuredSessionSavedTabs: vi.fn(),
    chatTabPersonOf: () => 'no-one',
    chatTabPeople: () => [],
    closeChatTabs: async () => ({ hostList: true })
  }

  await pruneMetadataMissingFromAuthoritativeLocalScan({
    store,
    repo,
    gitWorktrees: [
      {
        path: '/repo',
        head: 'abc',
        branch: 'refs/heads/main',
        isBare: false,
        isMainWorktree: true
      },
      {
        path: '/repo-wt/prunable',
        head: 'abc',
        branch: 'refs/heads/p',
        isBare: false,
        isMainWorktree: false,
        prunable: true
      }
    ],
    scan: store.captureNativeLocalWorktreeMetadataScanExpectation(repo),
    scanGeneration: getLocalWorktreeScanGeneration(repo.id),
    platform: 'linux',
    pathsExistOrAreUnverifiable: async (paths) =>
      new Map(paths.map((p) => [p, p === '/repo-wt/still-on-disk'])),
    runtime
  })

  expect(rig.store.listVisibleSessionIds().sort()).toEqual([
    'sess-active',
    'sess-archived',
    'sess-existing',
    'sess-live'
  ])
  expect(rig.store.getConversation('sess-deleted')).not.toBeNull()
  expect(rig.store.getConversation('sess-prunable')).not.toBeNull()
  expect(retiredSnapshots.sort()).toEqual(['sess-deleted', 'sess-prunable'])
})
