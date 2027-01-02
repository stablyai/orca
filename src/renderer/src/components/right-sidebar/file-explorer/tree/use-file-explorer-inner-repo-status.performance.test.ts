// @vitest-environment happy-dom
// Perf contract for inner repo colors in Files, guarding against the whole-batch rereads of #69567:
// only open repos are read, and an unchanged workspace status reads none again.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import type * as ResolveOwner from '@/lib/workspace/ownership/resolve-owner'
import { ORCA_WORKTREE_FILE_CHANGE_EVENT } from '@/runtime/files/watching/worktree-file-change-event'
import { notifyUnchangedGitStatus } from '@/store/slices/editor/git/unchanged-git-status-listeners'
import { ORCA_TERMINAL_COMMAND_FINISHED_EVENT } from '@/lib/terminal/output/terminal-command-finished-event'
import { GitAdmissionScheduler } from '#shared/git/admission/git-admission-scheduler'
import type { GitAdmissionTier } from '#shared/rpc-contract/source-control/git-admission-tier-params'
import type { GitStatusEntry, GitStatusResult } from '#shared/git/status/git-status-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { RuntimeEnvironmentStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import { GIT_SUBMODULE_WORKING_TREE_STATUS_RUNTIME_CAPABILITY } from '#shared/source-control/runtime/source-control-runtime-capabilities'
import { innerRepoNodeStatus } from './inner-repo-status'
import { createFileExplorerRowProjection } from './file-explorer-row-projection'
import { useFileExplorerInnerRepoStatus } from './use-file-explorer-inner-repo-status'

vi.mock('@/lib/workspace/ownership/worktree-git-copy', () => ({
  resolveWorktreeGitCopyNow: () => ({ transport: { kind: 'local' } })
}))

const ownerReads = vi.hoisted(() => ({ count: 0 }))
const owner = vi.hoisted((): { target: RuntimeClientTarget } => ({ target: { kind: 'local' } }))
vi.mock('@/lib/workspace/ownership/resolve-owner', async (original) => {
  const real = await original<typeof ResolveOwner>()
  return {
    ...real,
    resolveOwner: (...args: Parameters<typeof real.resolveOwner>) => {
      ownerReads.count += 1
      return real.resolveOwner(...args)
    },
    runtimeTargetForWorkspaceOwner: () => {
      ownerReads.count += 1
      return owner.target
    }
  }
})

const initial = useAppStore.getState()
const initialApi = window.api
type SubmoduleRead = Parameters<typeof window.api.git.submoduleStatus>[0]

let reads: string[] = []
let tiers: (GitAdmissionTier | undefined)[] = []
let running: Set<string | undefined>
let heldReads: Promise<void> | undefined
let innerStatus: Pick<GitStatusResult, 'entries' | 'didHitLimit' | 'ignoreCase'>

beforeEach(() => {
  vi.useFakeTimers()
  owner.target = { kind: 'local' }
  setLocalRuntimeCapabilitiesForTests([GIT_SUBMODULE_WORKING_TREE_STATUS_RUNTIME_CAPABILITY])
  reads = []
  tiers = []
  running = new Set()
  heldReads = undefined
  innerStatus = { entries: [{ path: 'a.ts', status: 'modified', area: 'unstaged' }] }
  const submoduleStatus = async ({ submodulePath, admissionTier, requestToken }: SubmoduleRead) => {
    reads.push(submodulePath)
    tiers.push(admissionTier)
    running.add(requestToken ?? submodulePath)
    await heldReads
    running.delete(requestToken ?? submodulePath)
    return innerStatus
  }
  const cancelStatus = async ({ requestToken }: { requestToken: string }) => {
    running.delete(requestToken)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook calls only the read under count and its cancel.
  window.api = { git: { submoduleStatus, cancelStatus } } as unknown as typeof window.api
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  setLocalRuntimeCapabilitiesForTests(null)
  window.api = initialApi
  useAppStore.setState(initial, true)
})

const settle = () => act(async () => vi.advanceTimersByTimeAsync(10_000))

function renderInnerRepos(repoCount: number, openCount: number) {
  const names = Array.from({ length: repoCount }, (_, index) => `repo-${index}`)
  const rowProjection = createFileExplorerRowProjection(
    names.map((name) => ({
      name,
      path: `/project/${name}`,
      relativePath: name,
      isDirectory: true,
      depth: 0
    }))
  )
  const input = ({
    open = openCount,
    worktreePath = '/project',
    activeWorktreeId = 'W1'
  }: {
    open?: number
    worktreePath?: string | null
    activeWorktreeId?: string
  } = {}) => ({
    activeRepo: null,
    activeWorktreeId,
    entries: names.map((name): GitStatusEntry => ({
      path: `${name}/`,
      status: 'untracked',
      area: 'untracked'
    })),
    expanded: new Set(names.slice(0, open).map((name) => `/project/${name}`)),
    ignoreCase: false,
    rowProjection,
    worktreePath
  })
  const hook = renderHook(useFileExplorerInnerRepoStatus, { initialProps: input() })
  const update = (change: Parameters<typeof input>[0]) => hook.rerender(input(change))
  return {
    ...hook,
    update,
    show: (open: number, worktreePath?: string | null) => update({ open, worktreePath })
  }
}

const vendorEntries: GitStatusEntry[] = [
  { path: 'vendor/sdk/', status: 'untracked', area: 'untracked' }
]
const scopedInput = (displayRoot: string) => ({
  activeRepo: null,
  activeWorktreeId: 'W1',
  displayRoot,
  entries: vendorEntries,
  expanded: new Set<string>(),
  ignoreCase: true,
  rowProjection: createFileExplorerRowProjection([]),
  worktreePath: '/project'
})

const changeFile = (absolutePath: string) =>
  window.dispatchEvent(
    new CustomEvent(ORCA_WORKTREE_FILE_CHANGE_EVENT, {
      detail: {
        runtimeEnvironmentId: null,
        payload: { worktreePath: '/project', events: [{ kind: 'update', absolutePath }] }
      }
    })
  )

it.each([
  [0, 0],
  [1, 1],
  [10, 10],
  [100, 10]
])('reads %i open repos %i times and no closed one', async (open, expected) => {
  renderInnerRepos(100, open)
  await settle()
  expect(reads).toHaveLength(expected)
})

it('reads again only the repo that changed', async () => {
  const { result, show } = renderInnerRepos(10, 10)
  await settle()
  expect(result.current.innerRepoStatuses.size).toBe(10)
  reads = []

  // An equal workspace status, as new rows and as an unchanged read.
  show(10)
  notifyUnchangedGitStatus('W1')
  await settle()
  expect(reads).toEqual([])

  changeFile('/project/README.md')
  await settle()
  expect(reads).toEqual([])

  changeFile('/project/repo-3/a.ts')
  await settle()
  expect(reads).toEqual(['repo-3'])
})

// Ten rereads at the workspace's own priority held its status up (#69567).
it.each([undefined, 'Ubuntu'])(
  'queues broad rereads behind the workspace status (WSL distro: %s)',
  async (wslDistro) => {
    const { result } = renderInnerRepos(10, 10)
    await settle()
    tiers = []
    window.dispatchEvent(new Event('focus'))
    await settle()
    expect(tiers).toHaveLength(10)

    const scheduler = new GitAdmissionScheduler({ generalCap: 4 })
    const starts: string[] = []
    const queue = (name: string, tier?: GitAdmissionTier) =>
      scheduler.acquire({ args: ['status'], cwd: '/project', wslDistro, tier }).then((grant) => {
        starts.push(name)
        return grant
      })
    const inner = tiers.map((tier) => queue('inner', tier))
    const first = await inner[0]
    const startedBefore = starts.length
    void queue('workspace', 'status')
    first.release()
    await vi.advanceTimersByTimeAsync(0)
    expect(starts.slice(startedBefore)).toEqual(['workspace'])

    tiers = []
    changeFile('/project/repo-3/a.ts')
    await settle()
    act(() => result.current.refreshInnerRepos())
    await settle()
    expect(tiers).toEqual(Array(11).fill('status'))
  }
)

it.each([
  ['closing the folders', { open: 0 }],
  ['hiding Files', { worktreePath: null }],
  ['switching the workspace', { activeWorktreeId: 'W2', open: 0 }]
])('cancels unfinished reads on %s', async (_, change) => {
  heldReads = new Promise(() => {})
  const { update } = renderInnerRepos(10, 10)
  await settle()
  expect(running.size).toBe(10)

  update(change)
  await settle()
  expect(running.size).toBe(0)
})

it('reads nothing while Files is hidden, and open repos once when it shows again', async () => {
  const { show } = renderInnerRepos(10, 1)
  await settle()
  reads = []
  show(1, null)
  changeFile('/project/repo-0/a.ts')
  await settle()
  expect(reads).toEqual([])

  show(1)
  await settle()
  expect(reads).toEqual(['repo-0'])
})

it('skips only file saves past the entry limit, so a repo that shrank is corrected', async () => {
  innerStatus.didHitLimit = true
  const { result } = renderInnerRepos(1, 1)
  await settle()
  innerStatus = { entries: [] }
  reads = []

  changeFile('/project/repo-0/a.ts')
  await settle()
  expect(reads).toEqual([])

  window.dispatchEvent(
    new CustomEvent(ORCA_TERMINAL_COMMAND_FINISHED_EVENT, { detail: { worktreeId: 'W1' } })
  )
  await settle()
  expect(reads).toEqual(['repo-0'])
  expect(result.current.innerRepoStatuses.get('repo-0')?.entries).toEqual([])
})

it('matches other letter cases once a later read finds that Git ignores case', async () => {
  const { result } = renderInnerRepos(1, 1)
  await settle()
  innerStatus = { entries: structuredClone(innerStatus.entries), ignoreCase: true }

  act(() => result.current.refreshInnerRepos())
  await settle()
  expect(
    innerRepoNodeStatus(result.current.innerRepoStatuses, {
      isDirectory: false,
      relativePath: 'repo-0/A.ts'
    })
  ).toBe('modified')
})

// A v1.4.330 host answers this read with what a moved submodule committed, so clean files looked edited.
it('asks only a paired host that knows the read, and keeps no letters from another version', async () => {
  owner.target = { kind: 'environment', environmentId: 'paired' }
  const connect = (capabilities: string[]) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only the capabilities.
    const status = { status: { capabilities }, checkedAt: 1 } as unknown as RuntimeEnvironmentStatus
    act(() => useAppStore.setState({ runtimeStatusByEnvironmentId: new Map([['paired', status]]) }))
  }
  const updated = [GIT_SUBMODULE_WORKING_TREE_STATUS_RUNTIME_CAPABILITY]
  const { result, show } = renderInnerRepos(2, 2)
  await settle()
  expect(reads).toEqual([])

  connect([])
  act(() => result.current.refreshInnerRepos())
  window.dispatchEvent(new Event('focus'))
  await settle()
  expect(reads).toEqual([])

  connect(updated)
  await settle()
  expect(reads).toEqual(['repo-0', 'repo-1'])
  expect(result.current.innerRepoStatuses.size).toBe(2)

  connect([])
  expect(result.current.innerRepoStatuses.size).toBe(0)
  await settle()
  expect(reads).toHaveLength(2)

  heldReads = new Promise(() => {})
  connect(updated)
  await settle()
  expect(reads).toHaveLength(4)
  expect(result.current.innerRepoStatuses.size).toBe(0)
  show(0)
  await settle()
  expect(running.size).toBe(0)
})

it('reads the repo that holds the folder Files is scoped to', async () => {
  const { rerender } = renderHook(useFileExplorerInnerRepoStatus, {
    initialProps: scopedInput('Vendor/SDK/src')
  })
  await settle()
  expect(reads).toEqual(['Vendor/SDK'])

  rerender(scopedInput('vendor/sdk-docs'))
  await settle()
  expect(reads).toEqual(['Vendor/SDK'])
})

it.each([5, 50])(
  'adds no work to a project without inner repos (%i switches and writes)',
  (count) => {
    const rowProjection = createFileExplorerRowProjection([])
    const input = (index: number) => ({
      activeRepo: null,
      activeWorktreeId: `W${index}`,
      entries: [],
      expanded: new Set<string>(),
      ignoreCase: false,
      rowProjection,
      worktreePath: `/project-${index}`
    })
    let renders = 0
    const { rerender } = renderHook(
      (props: ReturnType<typeof input>) => {
        renders += 1
        return useFileExplorerInnerRepoStatus(props)
      },
      { initialProps: input(0) }
    )
    renders = 0
    for (let index = 1; index <= count; index += 1) {
      rerender(input(index))
    }
    const switchRenders = renders
    ownerReads.count = 0
    for (let index = 0; index < count; index += 1) {
      act(() => useAppStore.setState({ activeFileId: `file-${index}` }))
    }
    expect({ switchRenders, ownerReads: ownerReads.count }).toEqual({
      switchRenders: count,
      ownerReads: 0
    })
  }
)
