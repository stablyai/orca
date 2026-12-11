// The offline bridge's seams beyond the chokepoint (slice 10): cwd-less gh/glab, quick open and
// search, automations, Settings' base ref, hooks, PR start points, transcripts and folder launch.
// Each refuses with the offline kind (Move or Remove), never a "start it" or "retry" one.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Fs from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import type * as Preflight from '../../ipc/preflight/preflight-wsl-refusal-retry'

const probe = vi.hoisted(() => vi.fn(async () => 'running' as const))
vi.mock('../discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readWslDistroRunningState: probe
}))
const broadcast = vi.hoisted(() => vi.fn())
vi.mock('../../ipc/preflight/preflight-wsl-refusal-retry', async (importOriginal) => ({
  ...(await importOriginal<typeof Preflight>()),
  broadcastWhenWslDistroRunning: broadcast
}))
// Every orca.yaml read a hook path could make over 9P.
const touched = vi.hoisted(() => vi.fn())
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof Fs>()
  const fs = {
    ...actual,
    existsSync: (path: Fs.PathLike) => (touched(path), actual.existsSync(path)),
    readFileSync: actual.readFileSync
  }
  return { ...fs, default: fs }
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const readFile = (...args: Parameters<typeof actual.readFile>) => {
    touched(args[0])
    return actual.readFile(...args)
  }
  const fs = { ...actual, readFile }
  return { ...fs, default: fs }
})
vi.mock('../../../shared/file-content/node-bounded-file-reader', () => ({
  readNodeFileWithinLimit: async (path: string) => {
    touched(path)
    throw Object.assign(new Error('absent'), { code: 'ENOENT' })
  }
}))

const { getLocalProjectGhExecOptions } =
  await import('../../workspaces/execution-host/project-runtime-git-options')
const { localGitOptionArgs } = await import('../../ipc/source-control/gitlab-repo-access')
const { githubRepoContext } = await import('../../github/repositories/github-repository-identity')
const { assertBundledRipgrepRootDistroRunning } =
  await import('../../ripgrep/bundled-ripgrep-wsl-distro-gate')
const { describeStoppedWslDistroRefusal } =
  await import('../../automations/dispatch/dispatch-refusal')
const { registerBaseRefQueryHandlers } = await import('../../ipc/repos/base-ref-query-handlers')
const { RuntimeRepositoryRefQueries } =
  await import('../../runtime/repositories/runtime-repository-ref-queries')
const { loadHooks, loadHooksAsync } = await import('../../workspace-hooks/hooks')
const { inspectWorkspaceHooks } = await import('../../workspace-hooks/workspace-hook-inspection')
const { resolvePrStartPointUnlessWslStopped } =
  await import('../../github/pull-requests/start-points/pr-start-point-wsl-gate')
const { admitWslTranscriptPath } =
  await import('../../native-chat/transcript-filesystem/wsl-transcript-running-admission')
const { partialRuntimeStore } =
  await import('../../runtime/construction/test-context/runtime-store-partial-fixture')
const {
  noteWslBridgeOffline,
  resetWslBridgeOfflineForTests,
  setWslBridgeOfflineProjectRoots,
  WslBridgeOfflineError
} = await import('./wsl-bridge-offline')
const { WSL_BRIDGE_OFFLINE_CODE } =
  await import('../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal')

const REPO = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\app'
const repo = { id: 'r1', path: REPO, displayName: 'app', badgeColor: '#000', addedAt: 1 }
// A moved project: its runtime is the same distro, but its path is not a bridge path.
const moved = { ...repo, id: 'r2', path: 'C:\\src\\moved' }
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these reads use only the repo and settings.
const store = { getRepo: () => repo, getRepos: () => [repo], getSettings: () => ({}) } as never

describe('the offline bridge at its seams', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    setWslBridgeOfflineProjectRoots(() => [REPO])
    noteWslBridgeOffline(true)
    vi.clearAllMocks()
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    resetWslBridgeOfflineForTests()
  })

  it('refuses cwd-less gh and glab by the project path, not by its distro', () => {
    expect(() => getLocalProjectGhExecOptions({}, repo)).toThrow(WslBridgeOfflineError)
    expect(() => localGitOptionArgs(store, repo)).toThrow(WslBridgeOfflineError)
    expect(() => getLocalProjectGhExecOptions({}, moved)).not.toThrow()
    expect(() => localGitOptionArgs(store, moved)).not.toThrow()
  })

  it('refuses a distro-routed gh repo context (PR watch, refresh, head check) by its path', () => {
    // getLocalProjectWorktreeGitOptions callers pass only a distro to gh; the context is shared.
    const ubuntu = { wslDistro: 'Ubuntu' }
    expect(() => githubRepoContext(REPO, null, ubuntu)).toThrow(WslBridgeOfflineError)
    expect(() => githubRepoContext(moved.path, null, ubuntu)).not.toThrow()
    noteWslBridgeOffline(false)
    expect(() => githubRepoContext(REPO, null, ubuntu)).not.toThrow()
  })

  it('refuses quick open and search with the offline kind, not "retry in a moment"', async () => {
    await expect(
      assertBundledRipgrepRootDistroRunning(REPO, partialRuntimeStore())
    ).rejects.toBeInstanceOf(WslBridgeOfflineError)
  })

  it("fails a scheduled run with the offline code, not 'distro stopped'", async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the refusal reads only the cwd.
    const target = { ok: true, cwd: REPO } as never
    await expect(describeStoppedWslDistroRefusal(store, target)).resolves.toMatchObject({
      errorCode: 'wslBridgeOffline',
      errorParams: { distro: 'Ubuntu' }
    })
  })

  it("answers Settings' base ref without arming the running-distro poll", async () => {
    type Ipc = Parameters<typeof registerBaseRefQueryHandlers>[1]
    const handlers = new Map<string, Parameters<NonNullable<Ipc>['handle']>[1]>()
    registerBaseRefQueryHandlers(store, {
      handle: (channel, handler) => void handlers.set(channel, handler)
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler ignores its event.
    const answer = await handlers.get('repos:getBaseRefDefault')!({} as never, { repoId: 'r1' })
    expect(answer).toEqual({ defaultBaseRef: null, remoteCount: 0 })
    expect(broadcast).not.toHaveBeenCalled()
    expect(probe).not.toHaveBeenCalled()
  })

  it("answers a paired client's base ref without the field that makes it re-ask", async () => {
    const queries = new RuntimeRepositoryRefQueries({ resolveRepo: async () => repo })
    // `refusedWslDistro` would have the client re-ask once the distro runs: nothing waits here.
    await expect(queries.getDefault('r1')).resolves.toEqual({
      defaultBaseRef: null,
      remoteCount: 0
    })
    expect(probe).not.toHaveBeenCalled()
  })

  it('reads no orca.yaml over 9P: loadHooks, loadHooksAsync and the Settings inspection', async () => {
    expect(loadHooks(REPO)).toBeNull()
    await expect(loadHooksAsync(REPO)).resolves.toBeNull()
    await expect(inspectWorkspaceHooks({ path: REPO, kind: 'git' })).resolves.toMatchObject({
      status: 'ok',
      hasHooks: false
    })
    expect(touched).not.toHaveBeenCalled()
  })

  it('answers a PR start point with the coded offline text', async () => {
    const resolve = vi.fn(async () => 'sha')
    const result = await resolvePrStartPointUnlessWslStopped({ path: REPO }, {}, resolve)
    expect(result).toEqual({ error: expect.stringContaining(WSL_BRIDGE_OFFLINE_CODE) })
    expect(resolve).not.toHaveBeenCalled()
  })

  it('refuses a transcript read with the offline kind', async () => {
    await expect(admitWslTranscriptPath(`${REPO}\\.codex\\s.jsonl`)).rejects.toBeInstanceOf(
      WslBridgeOfflineError
    )
    expect(probe).not.toHaveBeenCalled()
  })

  it('leaves every seam as today with the gate off', async () => {
    noteWslBridgeOffline(false)
    expect(() => getLocalProjectGhExecOptions({}, repo)).not.toThrow()
    await expect(loadHooksAsync(REPO)).resolves.toBeNull()
    expect(touched).toHaveBeenCalled()
  })
})
