import { describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { resolveNewWorkspaceRepoSelectionGate } from './new-workspace-dialog-repo-selection'

type TestRepo = { id: string; executionHostId: ExecutionHostId }
type GateArgs = Parameters<typeof resolveNewWorkspaceRepoSelectionGate<TestRepo>>[0]

const REPO_LOCAL: TestRepo = { id: 'repo-1', executionHostId: 'local' }
const REPO_REMOTE: TestRepo = { id: 'repo-2', executionHostId: 'runtime:srv-1' }

const BASE: GateArgs = {
  visible: true,
  hasClient: true,
  repos: [REPO_LOCAL],
  selectedRepo: null,
  desktopFetchSettled: true,
  serverHostIds: [],
  loadedServerHostIds: new Set<ExecutionHostId>(),
  relayWaitTimedOut: false
}

describe('resolveNewWorkspaceRepoSelectionGate', () => {
  it('holds agent detection until auto-selection commits a repo, then unblocks', () => {
    expect(resolveNewWorkspaceRepoSelectionGate(BASE).selectionSettled).toBe(false)
    expect(
      resolveNewWorkspaceRepoSelectionGate({ ...BASE, selectedRepo: REPO_LOCAL }).selectionSettled
    ).toBe(true)
  })

  it('unblocks on 0 repos once desktop and relay discovery settle or time out', () => {
    expect(
      resolveNewWorkspaceRepoSelectionGate({ ...BASE, repos: [], desktopFetchSettled: false })
        .selectionSettled
    ).toBe(false)

    const waitingOnRelay = resolveNewWorkspaceRepoSelectionGate({
      ...BASE,
      repos: [],
      serverHostIds: ['runtime:srv-1']
    })
    expect(waitingOnRelay.selectionSettled).toBe(false)
    expect(waitingOnRelay.waitingForRelayServers).toBe(true)

    expect(
      resolveNewWorkspaceRepoSelectionGate({
        ...BASE,
        repos: [],
        serverHostIds: ['runtime:srv-1'],
        relayWaitTimedOut: true
      }).selectionSettled
    ).toBe(true)

    expect(resolveNewWorkspaceRepoSelectionGate({ ...BASE, repos: [] }).selectionSettled).toBe(true)
  })

  it('gates folder-launch initialRepo until matched repo is selected or target host settles', () => {
    // Match already in cache: wait for effect to select it before detecting agents.
    expect(
      resolveNewWorkspaceRepoSelectionGate({
        ...BASE,
        initialRepoId: REPO_LOCAL.id,
        initialRepoHost: 'local'
      }).selectionSettled
    ).toBe(false)

    // Missing from desktop list: wait while fetch runs, unblock once fetch settles (missing or failed).
    expect(
      resolveNewWorkspaceRepoSelectionGate({
        ...BASE,
        repos: [],
        desktopFetchSettled: false,
        initialRepoId: REPO_LOCAL.id,
        initialRepoHost: 'local'
      }).selectionSettled
    ).toBe(false)
    expect(
      resolveNewWorkspaceRepoSelectionGate({
        ...BASE,
        repos: [],
        desktopFetchSettled: true,
        initialRepoId: REPO_LOCAL.id,
        initialRepoHost: 'local'
      }).selectionSettled
    ).toBe(true)

    // Runtime server initialRepo waits for its server to respond and unblocks on timeout.
    const runtimePending = resolveNewWorkspaceRepoSelectionGate({
      ...BASE,
      repos: [],
      serverHostIds: ['runtime:srv-1'],
      initialRepoId: REPO_REMOTE.id,
      initialRepoHost: 'runtime:srv-1'
    })
    expect(runtimePending.selectionSettled).toBe(false)
    expect(runtimePending.waitingForRelayServers).toBe(true)
    expect(
      resolveNewWorkspaceRepoSelectionGate({
        ...BASE,
        repos: [],
        serverHostIds: ['runtime:srv-1'],
        loadedServerHostIds: new Set<ExecutionHostId>(['runtime:srv-1']),
        initialRepoId: REPO_REMOTE.id,
        initialRepoHost: 'runtime:srv-1'
      }).selectionSettled
    ).toBe(true)
  })
})
