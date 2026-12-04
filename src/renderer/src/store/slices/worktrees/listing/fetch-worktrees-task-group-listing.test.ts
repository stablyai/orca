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

const groups = (name: string): WorkspaceAgentTaskGroups => ({
  groups: [{ id: name, name, createdAt: 0 }],
  groupIdByTabId: {}
})

function detected(
  repo: string,
  agentTaskGroups: WorkspaceAgentTaskGroups | undefined
): DetectedWorktree {
  const path = `/repos/${repo}/main`
  return {
    id: `${repo}::${path}`,
    repoId: repo,
    path,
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
    ...(agentTaskGroups ? { agentTaskGroups } : {})
  }
}

/**
 * A store listing one local repo, whose provider requests stay open until the test answers them.
 * Each test uses its own repo, since the write queue's saved times are kept per workspace.
 */
function harness(repo: string) {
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
    repos: [{ id: repo, path: `/repos/${repo}`, displayName: repo, badgeColor: '#000', addedAt: 0 }]
  })
  const row = detected(repo, undefined)
  /** Answers the nth provider request with the row holding these groups. */
  const answer = (sequence: number, rowGroups: WorkspaceAgentTaskGroups | undefined): void =>
    answers[sequence - 1]({
      providerRequestId: listDetected.mock.calls[sequence - 1]![0].providerRequestId,
      status: 'complete',
      repoId: repo,
      authority: { kind: 'local', executionHostId: 'local' },
      result: {
        repoId: repo,
        authoritative: true,
        source: 'git',
        catalogVersion: { epoch: 'e1', sequence },
        worktrees: [detected(repo, rowGroups)]
      }
    })
  const shown = (): string[] =>
    store
      .getState()
      .worktreesByRepo[repo]?.[0]?.agentTaskGroups?.groups.map((group) => group.name) ?? []
  /** Shows a set on the row, as the meta update does when it writes. */
  const showOnRow = (rowGroups: WorkspaceAgentTaskGroups): void =>
    store.setState((s) => ({
      worktreesByRepo: {
        ...s.worktreesByRepo,
        [repo]: s.worktreesByRepo[repo]!.map((r) => ({ ...r, agentTaskGroups: rowGroups }))
      }
    }))
  /** A write whose host answer the test releases. */
  const heldWrite = (rowGroups: WorkspaceAgentTaskGroups, ok: boolean) => {
    let release!: () => void
    const answered = new Promise<void>((resolve) => {
      release = resolve
    })
    const writeStore = {
      getState: (): AppState => ({
        ...store.getState(),
        updateWorktreeMeta: async () => {
          await answered
          return ok ? { ok: true as const } : { ok: false as const, error: 'refused' }
        }
      }),
      setState: store.setState
    }
    showOnRow(rowGroups)
    const done = writeAgentTaskGroupsToHost(
      writeStore,
      composeWorktreeHostIdentity('local', row.id),
      rowGroups
    )
    return { release, done }
  }
  const list = () => store.getState().fetchWorktrees(repo, { suppressRemoteLineageRefresh: true })
  return { store, listDetected, answer, shown, showOnRow, heldWrite, list }
}

describe('task-group saves during a shared listing', () => {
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
    const h = harness('repo-joined')
    const first = h.list()
    h.answer(1, groups('older'))
    await first
    expect(h.shown()).toEqual(['older'])

    // A detected-only listing begins while the host still holds the older set.
    const detectedOnly = h.store.getState().fetchDetectedWorktrees('repo-joined')
    // A write is sent and saved after it began.
    const write = h.heldWrite(groups('saved'), true)
    write.release()
    await expect(write.done).resolves.toEqual({ ok: true })
    // fetchWorktrees joins that listing, taking its snapshot only after the write.
    const joined = h.list()
    expect(h.listDetected).toHaveBeenCalledTimes(2)

    h.answer(2, groups('older'))
    await Promise.all([detectedOnly, joined])
    expect(h.shown()).toEqual(['saved'])
  })

  it('keeps the groups of a write sent before the listing began but saved after it', async () => {
    const h = harness('repo-sent-before')
    const first = h.list()
    h.answer(1, groups('older'))
    await first

    // Sent at t=5; the listing begins at t=10 and reads the host before the write commits.
    const write = h.heldWrite(groups('saved'), true)
    const listing = h.list()
    // The write commits and is answered at t=12, before the listing merges at t=14.
    write.release()
    await write.done
    h.answer(2, groups('older'))
    await listing
    expect(h.shown()).toEqual(['saved'])
  })

  it("applies the host's groups after a refused write, so the refusal's refetch restores them", async () => {
    const h = harness('repo-refused')
    const first = h.list()
    h.answer(1, groups('host set'))
    await first

    const write = h.heldWrite(groups('refused edit'), false)
    expect(h.shown()).toEqual(['refused edit'])
    write.release()
    await expect(write.done).resolves.toEqual({ ok: false, error: 'refused' })
    const refetch = h.list()
    h.answer(2, groups('host set'))
    await refetch
    expect(h.shown()).toEqual(['host set'])
  })

  it("applies another device's change from a listing that began after this device's last save", async () => {
    const h = harness('repo-other-device')
    const first = h.list()
    h.answer(1, groups('older'))
    await first
    const write = h.heldWrite(groups('saved here'), true)
    write.release()
    await write.done

    const later = h.list()
    h.answer(2, groups('saved elsewhere'))
    await later
    expect(h.shown()).toEqual(['saved elsewhere'])
  })
})
