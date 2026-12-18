// A paired machine's own WSL host reaches this window only through it, so removing the machine
// removes it too. These checks matched the removed id alone, so a relayed host of a removed machine
// stayed live in each: its status columns, host metadata, worktree rows and sender bots.
import { describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { RuntimeEnvironmentStatus } from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import { buildCrossStoreLineageView } from '../../../../shared/worktree/lineage/cross-store-lineage-resolution'
import { buildCrossHostIndex } from '@/components/native-chat/messages/agent-senders/resolve-cross-host-sender-bot'
import { selectWorkspaceStatusesForHost } from '../workspaces/status/host-workspace-status-columns'
import { pruneRemovedRuntimeHostMetadata } from '../slices/worktrees/teardown/removed-runtime-host-metadata'
import { dropWorktreeRowsForRemovedRuntimeEnvironments } from '../slices/worktrees/teardown/stale-runtime-worktree-rows'
import { createTestStore } from '../testing/app-store-test-fixture'
import { omitRuntimeHostedRecordEntries } from './removed-runtime-host-rows'

const RELAYED = 'relayed-wsl:desk-pc:wsl%3AUbuntu'
const REMOVED = new Set(['desk-pc'])
const NO_REMOVALS = new Set<string>()

describe("a removed machine's relayed WSL host", () => {
  it('offers none of its own status columns', () => {
    const local = [{ id: 'todo', label: 'To do' }]
    const state = {
      workspaceStatuses: local,
      hostWorkspaceStatuses: { [RELAYED]: [{ id: 'host-only', label: 'Host only' }] }
    }
    const owner = { runtimeOwnerEnvironmentId: RELAYED }
    // Its columns while the machine is paired, so the removal is what drops them.
    expect(
      selectWorkspaceStatusesForHost({ ...state, removedRuntimeEnvironmentIds: NO_REMOVALS }, owner)
    ).toHaveLength(2)
    expect(
      selectWorkspaceStatusesForHost({ ...state, removedRuntimeEnvironmentIds: REMOVED }, owner)
    ).toEqual(local)
  })

  it('no longer holds the worktree visibility defaults support marks', () => {
    const state = {
      ...createTestStore().getState(),
      worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId: RELAYED,
      worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId: RELAYED
    }
    expect(pruneRemovedRuntimeHostMetadata(state, REMOVED)).toMatchObject({
      worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId: null,
      worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId: null
    })
  })

  it('drops the worktree rows it owns over SSH', () => {
    const row = { id: 'wt-1', runtimeOwnerEnvironmentId: RELAYED }
    expect(
      dropWorktreeRowsForRemovedRuntimeEnvironments({ repo: [row] }, REMOVED).removedRows
    ).toEqual([row])
  })

  it('is no eligible host for a sender bot', () => {
    const index = buildCrossHostIndex(undefined, new Map(), REMOVED, new Set(), [
      { id: RELAYED, name: 'Ubuntu' }
    ])
    expect(index.eligiblePairedHostIds.has(toRuntimeExecutionHostId(RELAYED))).toBe(false)
    expect(index.hostsByName.get('ubuntu')).toEqual([
      { hostId: toRuntimeExecutionHostId(RELAYED), excluded: true }
    ])
  })

  it('is no lineage store', () => {
    const status: RuntimeEnvironmentStatus = { status: null, checkedAt: 1 }
    const view = buildCrossStoreLineageView({
      own: { installationId: 'own', crossStoreLineageByChildKey: undefined },
      statusByEnvironmentId: new Map([[RELAYED, status]]),
      removedEnvironmentIds: REMOVED,
      crossStoreLineageByEnvironmentId: new Map()
    })
    expect(view.has(RELAYED)).toBe(false)
  })

  it('loses its host-keyed records, not only the marks naming it', () => {
    const relayedHost = toRuntimeExecutionHostId(RELAYED)
    const survivor = toRuntimeExecutionHostId('laptop')
    expect(omitRuntimeHostedRecordEntries({ [relayedHost]: 1, [survivor]: 2 }, REMOVED)).toEqual({
      [survivor]: 2
    })
    const state = {
      ...createTestStore().getState(),
      clientHostedBrowserCloseIntentsByEnvironment: { [RELAYED]: [], laptop: [] }
    }
    expect(
      pruneRemovedRuntimeHostMetadata(state, REMOVED)?.clientHostedBrowserCloseIntentsByEnvironment
    ).toEqual({ laptop: [] })
  })
})
