import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { partialRuntimeStore } from '../../../construction/test-context/runtime-store-partial-fixture'
import type { WorktreeMeta } from '../../../../../shared/worktree/meta-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { HostWorktreeTarget } from '../../../../../shared/worktree/host-qualified-identity'

import * as appEnvironment from '../../../../../shared/app-lifecycle/app-environment'

import { getRuntimeMetadataPath } from '../../../../../shared/remote-runtime/bootstrap/runtime-bootstrap'

import { UnixSocketTransport } from '../../transports/unix-socket-transport'
import { RpcDispatcher } from '../../dispatcher'
import { WORKTREE_METHODS } from './worktree'
import { STATUS_METHODS } from '../host-management/status'
import { REPO_METHODS } from '../projects/repo'
import { hashOrcaHookContent } from '../../../../../shared/hashing/orca-hook-content-hash'
import type {
  ArchiveHookApproval,
  ArchiveHookReport
} from '../../../../../shared/worktree/removal/archive-hook-decision'
import type { RpcRequest } from '../../core'
import { WorkspaceLifecycleQueue } from '../../../workspaces/lifecycle/workspace-lifecycle-queue'
import { installRealWorkerThreadChildProcesses } from '../../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '../../../../../shared/file-write/windows-transient-lock-removal'
import {
  drainBackgroundWorktreeRemovals,
  loadWorktreeRemovalRecords
} from '../../../../workspaces/removal/worktree-background-removal'

installRealWorkerThreadChildProcesses()
const cliPath = '../../../../../cli/index'
const { main }: { main: (argv: string[], cwd: string) => Promise<void> } = await import(cliPath)

const exec = promisify(execFile)
// The marker path is fixed per run, so the script and its approved hash are known up front.
const ARCHIVE_SCRIPT = 'echo archived > ../archived'
let directory = ''
let repoPath = ''
let checkout = ''
let id = ''
let meta: Record<string, WorktreeMeta>
let socket: UnixSocketTransport
let runtime: RemovalRuntime
let approvalSupported: boolean
const git = async (...args: string[]) => (await exec('git', args, { cwd: repoPath })).stdout.trim()
class RemovalRuntime extends OrcaRuntimeService {
  override readonly workspaceLifecycle = new WorkspaceLifecycleQueue()
}
async function discover(endpoint: string) {
  await writeFile(
    getRuntimeMetadataPath(directory),
    JSON.stringify({
      runtimeId: runtime.getRuntimeId(),
      pid: process.pid,
      transports: [{ kind: process.platform === 'win32' ? 'named-pipe' : 'unix', endpoint }],
      authToken: 'test',
      startedAt: 1
    })
  )
}
beforeEach(async () => {
  approvalSupported = true
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  directory = await realpath(await mkdtemp(join(tmpdir(), 'orca-cli-rm-')))
  await loadWorktreeRemovalRecords(directory)
  repoPath = join(directory, 'repo')
  checkout = join(directory, 'checkout')
  id = `repo::${checkout}`
  vi.stubEnv('ORCA_USER_DATA_PATH', directory)
  vi.stubEnv('ORCA_PAIRING_CODE', '')
  vi.stubEnv('ORCA_REMOTE_PAIRING', '')
  vi.stubEnv('ORCA_ENVIRONMENT', '')
  vi.stubEnv('ORCA_SHARED_TOOL_PROCESS_PROVIDER', '')
  vi.stubEnv('ORCA_AGENT_SESSION_TOOL_TOKEN', '')
  vi.stubEnv('ORCA_STRUCTURED_SESSION', '')
  vi.stubEnv('ORCA_TERMINAL_HANDLE', '')
  await mkdir(repoPath)
  await git('init', '-q')
  await git('checkout', '-qb', 'main')
  await git('config', 'user.email', 'rm@example.invalid')
  await git('config', 'user.name', 'CLI Removal')
  await git('config', 'maintenance.auto', 'false')
  await git('config', 'gc.auto', '0')
  await writeFile(join(repoPath, 'file'), 'seed')
  await git('add', '.')
  await git('commit', '-qm', 'seed')
  await git('worktree', 'add', '-qb', 'task', checkout)
  const repo: Repo = { id: 'repo', path: repoPath, displayName: 'repo', badgeColor: '', addedAt: 0 }
  vi.spyOn(appEnvironment, 'getAppEnvironment').mockReturnValue({
    getPath: () => directory,
    getAppPath: () => directory,
    getVersion: () => 'test',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  const taskMeta: WorktreeMeta = {
    displayName: 'task',
    instanceId: 'task',
    hostId: 'local',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0
  }
  meta = { [id]: taskMeta }
  const store = partialRuntimeStore({
    getRepos: () => [repo],
    getSshTargets: () => [],
    getRepo: (repoId) => (repoId === repo.id ? repo : undefined),
    getAllWorktreeMeta: () => meta,
    getWorktreeMeta: (key) => meta[key],
    setWorktreeMeta: ({ id: key }: HostWorktreeTarget, value: Partial<WorktreeMeta>) =>
      (meta[key] = { ...taskMeta, ...meta[key], ...value }),
    removeWorktreeMeta: ({ id: key }: HostWorktreeTarget) => {
      delete meta[key]
    },
    getAllWorktreeLineage: () => ({}),
    getAllWorkspaceLineage: () => ({}),
    getProjects: () => [],
    getProfileStorageDirectory: () => directory,
    getRetiredWorktreeNameRegistry: () => ({ exhaustedTiers: 0, names: [] }),
    addRetiredWorktreeName: () => {},
    mergeRetiredWorktreeNames: () => false,
    flushOrThrow: () => {}
  })
  runtime = new RemovalRuntime(store)
  vi.spyOn(runtime, 'machineNameReady').mockResolvedValue(undefined)
  vi.spyOn(runtime, 'acquireFileWatcherRemoval').mockResolvedValue({ finish: async () => {} })
  vi.spyOn(runtime, 'closeFileWatchersForRemoval').mockResolvedValue(undefined)
  vi.spyOn(runtime, 'stopPtysForDestructiveWorktreeRemoval').mockResolvedValue(undefined)
  vi.spyOn(runtime, 'notifyWorktreesChanged').mockImplementation(() => {})
  const methods = [...STATUS_METHODS, ...REPO_METHODS, ...WORKTREE_METHODS]
  const dispatcher = new RpcDispatcher({ runtime, methods })
  const legacyDispatcher = new RpcDispatcher({
    runtime,
    methods: methods.filter(({ name }) => name !== 'worktree.archiveHookApproval')
  })
  const kind = process.platform === 'win32' ? 'named-pipe' : 'unix'
  const endpoint =
    process.platform === 'win32'
      ? String.raw`\\.\pipe\orca-rm-${process.pid}`
      : join(directory, 'rpc.sock')
  socket = new UnixSocketTransport({ kind, endpoint })
  socket.onMessage((message, reply) => {
    const request: RpcRequest = JSON.parse(message)
    const selected = approvalSupported ? dispatcher : legacyDispatcher
    void selected.dispatch(request).then((response) => reply(JSON.stringify(response)))
  })
  await socket.start()
  await discover(endpoint)
})
afterEach(async () => {
  await drainBackgroundWorktreeRemovals()
  await socket?.stop()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  process.exitCode = 0
  await removeTree(directory)
})

it.each<{
  label: string
  answer: ArchiveHookApproval | null
  report?: ArchiveHookReport
  refusal?: string
}>([
  {
    label: 'approved version',
    answer: { decision: 'run', approvedArchiveHash: hashOrcaHookContent(ARCHIVE_SCRIPT) },
    report: { decision: 'run', reason: 'approved', ran: true }
  },
  {
    label: 'unapproved',
    answer: { decision: 'needs-approval' },
    report: { decision: 'skip', reason: 'not-approved', ran: false }
  },
  {
    label: 'changed since approval',
    answer: { decision: 'run', approvedArchiveHash: hashOrcaHookContent('echo older') },
    refusal: 'worktree_archive_hook_changed'
  },
  {
    label: 'added after the desktop found none',
    answer: { decision: 'run', approvedArchiveHash: hashOrcaHookContent('') },
    refusal: 'worktree_archive_hook_changed'
  },
  { label: 'no desktop window', answer: null, refusal: 'worktree_archive_hook_undecided' }
])('runs the orca.yaml archive hook by default as the desktop would: $label', async (testCase) => {
  await writeFile(join(repoPath, 'orca.yaml'), `scripts:\n  archive: |\n    ${ARCHIVE_SCRIPT}\n`)
  const { answer } = testCase
  if (answer) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: removal calls only requestArchiveHookApproval on this notifier.
    runtime.setNotifier({ requestArchiveHookApproval: async () => answer } as never)
  }
  process.exitCode = 0
  vi.mocked(console.log).mockClear()
  await main(['worktree', 'rm', '--worktree', `id:${id}`, '--force', '--json'], repoPath)
  const reply = JSON.parse(String(vi.mocked(console.log).mock.calls.at(-1)?.[0]))
  if (testCase.refusal) {
    expect(reply.error.code).toBe(testCase.refusal)
    expect(existsSync(checkout)).toBe(true)
  } else {
    expect(reply.result.archiveHook).toEqual(testCase.report)
    expect(existsSync(checkout)).toBe(false)
  }
  expect(existsSync(archiveMarker())).toBe(testCase.report?.ran === true)
})

function archiveMarker(): string {
  return join(directory, 'archived')
}

it('removes a checkout with no archive script on an older host', async () => {
  approvalSupported = false
  await main(['worktree', 'rm', '--worktree', `id:${id}`, '--json'], repoPath)

  const reply = JSON.parse(String(vi.mocked(console.log).mock.calls.at(-1)?.[0]))
  expect(reply.result.removed).toBe(true)
  expect(existsSync(checkout)).toBe(false)
})

it.each([
  { kind: 'lock', message: /locked/i, prepare: () => git('worktree', 'lock', checkout) },
  {
    kind: 'dirty file',
    message: /uncommitted|modified|untracked|\?\? dirty\.txt/i,
    prepare: () => writeFile(join(checkout, 'dirty.txt'), 'unsaved work')
  }
])(
  'refuses a checkout with a $kind before running its approved archive',
  async ({ message, prepare }) => {
    await writeFile(join(repoPath, 'orca.yaml'), `scripts:\n  archive: |\n    ${ARCHIVE_SCRIPT}\n`)
    await prepare()
    const answer: ArchiveHookApproval = {
      decision: 'run',
      approvedArchiveHash: hashOrcaHookContent(ARCHIVE_SCRIPT)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: removal only asks the notifier about approval.
    runtime.setNotifier({ requestArchiveHookApproval: async () => answer } as never)

    await main(['worktree', 'rm', '--worktree', `id:${id}`, '--json'], repoPath)

    const reply = JSON.parse(String(vi.mocked(console.log).mock.calls.at(-1)?.[0]))
    expect(reply.error.message).toMatch(message)
    expect(existsSync(checkout)).toBe(true)
    expect(existsSync(archiveMarker())).toBe(false)
  }
)
