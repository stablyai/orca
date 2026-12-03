import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  HostQualifiedDetectedWorktreeResult,
  ListDetectedWorktreesArgs
} from '../../../../../../shared/worktree/catalog/detected-worktree-provider-contract'
import type { DetectedWorktree } from '../../../../../../shared/worktree/types'
import type { WorkspaceAgentTaskGroups } from '../../../../../../shared/agent-task-groups/agent-task-groups'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { AppState } from '../../../types'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { writeAgentTaskGroupsToHost } from '../../ui/agent-task-group-host-write'

const REPO = 'repo-groups'
const PATH = `/repos/${REPO}/main`
const ID = `${REPO}::${PATH}`

const groups = (name: string): WorkspaceAgentTaskGroups => ({
  groups: [{ id: name, name, createdAt: 0 }],
  groupIdByTabId: {}
})

function detected(agentTaskGroups: WorkspaceAgentTaskGroups): DetectedWorktree {
  return {
    id: ID,
    repoId: REPO,
    path: PATH,
    head: 'head',
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: true,
    displayName: 'main',
    displayNameMode: 'automatic',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1000,
    ownership: 'orca-managed',
    selectedCheckout: false,
    visible: true,
    agentTaskGroups
  }
}

describe('a task-group write during a shared listing', () => {
  const originalWindow = globalThis.window

  afterEach(() => {
    vi.restoreAllMocks()
    if (originalWindow === undefined) {
      // @ts-expect-error test cleanup for node environment
      delete globalThis.window
    } else {
      globalThis.window = originalWindow
    }
  })

  it('keeps the saved groups when a later caller joins a listing that began before the write', async () => {
    const answers: ((result: HostQualifiedDetectedWorktreeResult) => void)[] = []
    const listDetected = vi.fn(
      (args: ListDetectedWorktreesArgs) =>
        new Promise<HostQualifiedDetectedWorktreeResult>((resolve) => {
          answers.push((value) => resolve({ ...value, providerRequestId: args.providerRequestId }))
        })
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the local listing reads only worktrees.listDetected and optional cancelListDetected.
    globalThis.window = {
      api: { worktrees: { listDetected, cancelListDetected: vi.fn(async () => undefined) } }
    } as unknown as Window & typeof globalThis
    const store = createTestStore()
    seedStore(store, {
      repos: [
        { id: REPO, path: `/repos/${REPO}`, displayName: REPO, badgeColor: '#000', addedAt: 0 }
      ]
    })
    const answer = (sequence: number, rowGroups: WorkspaceAgentTaskGroups): void =>
      answers[sequence - 1]({
        providerRequestId: listDetected.mock.calls[sequence - 1]![0].providerRequestId,
        status: 'complete',
        repoId: REPO,
        authority: { kind: 'local', executionHostId: 'local' },
        result: {
          repoId: REPO,
          authoritative: true,
          source: 'git',
          catalogVersion: { epoch: 'e1', sequence },
          worktrees: [detected(rowGroups)]
        }
      })
    const shownGroups = (): string[] =>
      store
        .getState()
        .worktreesByRepo[REPO]?.[0]?.agentTaskGroups?.groups.map((group) => group.name) ?? []

    const first = store.getState().fetchWorktrees(REPO, { suppressRemoteLineageRefresh: true })
    answer(1, groups('older'))
    await first
    expect(shownGroups()).toEqual(['older'])

    // 1. A detected-only listing begins while the host still holds the older set.
    const detectedOnly = store.getState().fetchDetectedWorktrees(REPO)
    expect(listDetected).toHaveBeenCalledTimes(2)

    // 2. A task-group write is sent and saved; the row shows the saved set.
    const writeStore = {
      getState: (): AppState => ({
        ...store.getState(),
        updateWorktreeMeta: async () => ({ ok: true as const })
      }),
      setState: store.setState
    }
    const key = composeWorktreeHostIdentity('local', ID)
    await expect(writeAgentTaskGroupsToHost(writeStore, key, groups('saved'))).resolves.toEqual({
      ok: true
    })
    store.setState((s) => ({
      worktreesByRepo: {
        ...s.worktreesByRepo,
        [REPO]: s.worktreesByRepo[REPO]!.map((row) => ({
          ...row,
          agentTaskGroups: groups('saved')
        }))
      }
    }))

    // 3. fetchWorktrees joins that listing, taking its snapshot only after the write.
    const joined = store.getState().fetchWorktrees(REPO, { suppressRemoteLineageRefresh: true })
    expect(listDetected).toHaveBeenCalledTimes(2)

    // 4. The listing answers with the set it read before the write.
    answer(2, groups('older'))
    await Promise.all([detectedOnly, joined])
    expect(shownGroups()).toEqual(['saved'])
  })
})
