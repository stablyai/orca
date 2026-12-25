import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as ProcessHost from '@orca/process-host'
import { runProcess } from '@orca/process-host'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorkspaceSleepOutcome } from '../../../../shared/workspace/lifecycle/workspace-sleep'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { WslMoveCutover } from '../../../../shared/wsl-move/wsl-move-cutover'
import { WORKSPACE_SELECTOR_NOT_FOUND } from '../../../runtime/workspaces/catalog/workspace-selector-candidates'
import type * as WorktreeScanCache from '../../../git/worktrees/catalog/worktree-scan-cache'
import { listWorktreeGraphSharedStrict } from '../../../git/worktrees/catalog/worktree-scan-cache'
import { lastKnownWslMappedDrives } from '../../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { proveWslMoveTerminalsExited } from './wsl-move-exit-proof'
import { quiesceWslMove, sleepUntilPaused } from './wsl-move-quiesce'
import { wslMoveSleepFailures, type WslMoveSleepFacts } from './wsl-move-sleep-failures'

// Real Git, except where a case stands in for a listing Git cannot be made to give.
vi.mock('../../../git/worktrees/catalog/worktree-scan-cache', async (importOriginal) => {
  const original = await importOriginal<typeof WorktreeScanCache>()
  return {
    ...original,
    listWorktreeGraphSharedStrict: vi.fn(original.listWorktreeGraphSharedStrict)
  }
})

vi.mock('@orca/process-host', async (importOriginal) => {
  const original = await importOriginal<typeof ProcessHost>()
  return { ...original, runProcess: vi.fn(original.runProcess) }
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof FsPromises>()
  return { ...original, lstat: vi.fn(original.lstat) }
})

let root: string
let repoPath: string
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd })
const record = (name: string) => join(repoPath, '.git', 'worktrees', name)
const addWorktree = (name: string) => {
  git(repoPath, 'worktree', 'add', '-q', '-b', name, join(root, name))
  return join(root, name)
}
/** Git no longer registers it, but its folder and `.git` stay. */
const addForgottenWorktree = (name: string) => {
  const path = addWorktree(name)
  rmSync(record(name), { recursive: true })
  return path
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'wsl-move-sleep-failures-')))
  repoPath = join(root, 'repo')
  mkdirSync(repoPath)
  git(repoPath, 'init', '-q')
  git(repoPath, 'commit', '-q', '--allow-empty', '-m', 'first')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const id = (path: string) => `repo-1::${path}`
const local = { executionHostId: 'local' as const, stoppedSessionIds: [] }
const notFound = (path: string): WorkspaceSleepOutcome => ({
  worktreeId: id(path),
  failure: WORKSPACE_SELECTOR_NOT_FOUND,
  chatFailed: false,
  receipts: [local]
})
const slept = (path: string): WorkspaceSleepOutcome => ({
  worktreeId: id(path),
  chatFailed: false,
  receipts: [local]
})

function sleep(
  outcomes: WorkspaceSleepOutcome[],
  facts: {
    repo?: Partial<Repo>
    meta?: Record<string, WorktreeMeta>
    refreshTerminals?: () => Promise<boolean>
    hasLiveTerminal?: (worktreeId: string) => boolean
    stopChats?: WslMoveSleepFacts['stopChats']
    pausedIds?: readonly string[]
    exitCheckFollows?: boolean
    distroRunningState?: WslMoveSleepFacts['distroRunningState']
  } = {}
) {
  const repo: Repo = {
    id: 'repo-1',
    path: repoPath,
    displayName: 'repo',
    badgeColor: '',
    addedAt: 0,
    ...facts.repo
  }
  return wslMoveSleepFailures(outcomes, {
    store: { getRepos: () => [repo], getWorktreeMeta: (worktreeId) => facts.meta?.[worktreeId] },
    refreshTerminals: facts.refreshTerminals ?? (async () => true),
    hasLiveTerminal: facts.hasLiveTerminal ?? (() => false),
    pausedIds: facts.pausedIds ?? [],
    exitCheckFollows: facts.exitCheckFollows ?? true,
    distroRunningState: facts.distroRunningState ?? (async () => 'unverifiable'),
    stopChats: facts.stopChats ?? (() => Promise.reject(new Error('no chat host')))
  })
}
const NO_HINTS = { hints: [], unreadablePaneKeys: [], noCwdPaneKeys: [], staleCwdPaneKeys: [] }
const PAUSED = { failedWorktreeIds: [] }
const refused = (path: string, pauseReason = 'workspace_not_found') => ({
  failedWorktreeIds: [id(path)],
  pauseReason
})

describe('a saved worktree Sleep cannot find', () => {
  it('is skipped when its folder is gone', async () => {
    await expect(sleep([notFound(join(root, 'deleted'))])).resolves.toEqual(PAUSED)
  })

  it('leaves a missing folder to the later exit check when the terminals cannot be listed', async () => {
    const path = join(root, 'deleted')
    const refreshTerminals = async () => false
    await expect(sleep([notFound(path)], { refreshTerminals })).resolves.toEqual(PAUSED)
    // Nothing checks later for a conversion, and a terminal known to run always refuses.
    await expect(
      sleep([notFound(path)], { refreshTerminals, exitCheckFollows: false })
    ).resolves.toEqual(refused(path))
    await expect(
      sleep([notFound(path)], { refreshTerminals, hasLiveTerminal: () => true })
    ).resolves.toEqual(refused(path))
  })

  it('is skipped with its `.git` still there once Git no longer lists it, and keeps its files', async () => {
    const path = addForgottenWorktree('forgotten')
    writeFileSync(join(path, 'notes.txt'), 'x')
    await expect(sleep([notFound(path)])).resolves.toEqual(PAUSED)
    expect(existsSync(join(path, 'notes.txt'))).toBe(true)
  })

  it('is skipped when a separate clone took its folder', async () => {
    const path = join(root, 'clone')
    git(root, 'clone', '-q', repoPath, path)
    await expect(sleep([notFound(path)])).resolves.toEqual(PAUSED)
  })

  it('is skipped when only a leftover folder without `.git` remains', async () => {
    const path = join(root, 'leftover')
    mkdirSync(path)
    await expect(sleep([notFound(path)])).resolves.toEqual(PAUSED)
  })

  it('refuses while Git lists it', async () => {
    const path = addWorktree('listed')
    await expect(sleep([notFound(path)])).resolves.toEqual(refused(path))
  })

  it('refuses a folder that lost its `.git` while Git still lists it', async () => {
    const path = addWorktree('listed')
    rmSync(join(path, '.git'))
    await expect(sleep([notFound(path)])).resolves.toEqual(refused(path))
  })

  it('refuses when Git cannot list the project', async () => {
    const path = addForgottenWorktree('forgotten')
    rmSync(join(repoPath, '.git', 'HEAD'))
    await expect(sleep([notFound(path)])).resolves.toEqual(refused(path))
  })

  it('refuses when Git lists nothing at all', async () => {
    const path = addForgottenWorktree('forgotten')
    vi.mocked(listWorktreeGraphSharedStrict).mockResolvedValueOnce([])
    await expect(sleep([notFound(path)])).resolves.toEqual(refused(path))
  })

  it('refuses when Sleep failed for any other reason', async () => {
    const path = join(root, 'deleted')
    await expect(
      sleep([{ ...notFound(path), failure: 'terminal_liveness_unavailable' }])
    ).resolves.toEqual(refused(path, 'terminal_stop'))
  })

  it('refuses when Git left it out because it could not read its record', async () => {
    const path = addWorktree('half-read')
    writeFileSync(join(record('half-read'), 'gitdir'), '')
    await expect(sleep([notFound(path)])).resolves.toEqual(refused(path))
    rmSync(join(record('half-read'), 'gitdir'))
    await expect(sleep([notFound(path)])).resolves.toEqual(refused(path))
  })

  it('refuses while a terminal of it runs, or when the running terminals cannot be listed', async () => {
    const path = addForgottenWorktree('forgotten')
    await expect(
      sleep([notFound(path)], { hasLiveTerminal: (worktreeId) => worktreeId === id(path) })
    ).resolves.toEqual(refused(path))
    await expect(sleep([notFound(path)], { refreshTerminals: async () => false })).resolves.toEqual(
      refused(path)
    )
    await expect(
      sleep([notFound(path)], { refreshTerminals: () => Promise.reject(new Error('no daemon')) })
    ).resolves.toEqual(refused(path))
  })

  it('reads the running terminals again before trusting them', async () => {
    const path = addForgottenWorktree('forgotten')
    let running = false
    const refreshTerminals = async () => (running = true)
    await expect(
      sleep([notFound(path)], { refreshTerminals, hasLiveTerminal: () => running })
    ).resolves.toEqual(refused(path))
  })

  it('refuses when a chat of it did not stop, or its chats were never checked', async () => {
    const path = addForgottenWorktree('forgotten')
    await expect(sleep([{ ...notFound(path), chatFailed: true }])).resolves.toEqual(
      refused(path, 'chat_unproven')
    )
    await expect(sleep([{ ...notFound(path), receipts: [] }])).resolves.toEqual(
      refused(path, 'chat_unproven')
    )
  })
})

describe('a saved worktree on another share or in another distro', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const repo = { path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\app' }
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
    vi.mocked(runProcess).mockClear()
    vi.mocked(lstat).mockClear()
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    lastKnownWslMappedDrives.clear()
  })

  // Git's own spelling, which counts as absolute on any OS this runs on.
  it.each(['//nas/team/wt', '//wsl.localhost/Debian/home/me/wt'])(
    'is skipped without a look at %s, unless a terminal of it may run',
    async (path) => {
      await expect(sleep([notFound(path)], { repo })).resolves.toEqual(PAUSED)
      await expect(sleep([notFound(path)], { repo, hasLiveTerminal: () => true })).resolves.toEqual(
        refused(path)
      )
      await expect(
        sleep([notFound(path)], { repo, refreshTerminals: async () => false })
      ).resolves.toEqual(refused(path))
      expect(runProcess).not.toHaveBeenCalled()
      expect(lstat).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['//wsl.localhost/Ubuntu/home/me/wt', 'Ubuntu'],
    ['//wsl.localhost/UBUNTU/home/me/wt', 'UBUNTU'],
    ['//wsl$/ubuntu/home/me/wt', 'ubuntu']
  ])("is looked at when it is in the project's own distro, at %s", async (path, distro) => {
    vi.mocked(runProcess).mockRejectedValueOnce(new Error('no answer'))
    await expect(sleep([notFound(path)], { repo })).resolves.toEqual(refused(path))
    expect(vi.mocked(runProcess).mock.calls[0][0].args).toContain(distro)
  })

  it('starts no other distro in a pause without a plan', async () => {
    const pause = (path: string, state: 'running' | 'stopped' | 'unverifiable') =>
      sleep([notFound(path)], {
        repo,
        exitCheckFollows: false,
        distroRunningState: async (distro) => (distro === 'Debian' ? state : 'unverifiable')
      })
    const onDebian = '//wsl.localhost/Debian/home/me/wt'
    await expect(pause(onDebian, 'stopped')).resolves.toEqual(PAUSED)
    await expect(pause(onDebian, 'unverifiable')).resolves.toEqual(refused(onDebian))
    await expect(pause('//nas/team/wt', 'unverifiable')).resolves.toEqual(PAUSED)
    expect(runProcess).not.toHaveBeenCalled()
    expect(lstat).not.toHaveBeenCalled()

    // Running already: its folder is looked at, and one that can't be read is not taken for gone.
    vi.mocked(runProcess).mockRejectedValueOnce(new Error('no answer'))
    await expect(pause(onDebian, 'running')).resolves.toEqual(refused(onDebian))
    expect(vi.mocked(runProcess).mock.calls[0][0].args).toContain('Debian')
  })

  it('goes by where a mapped drive leads, for the project and for the workspace', async () => {
    lastKnownWslMappedDrives.set('W', { share: '\\\\wsl.localhost\\Ubuntu\\home', at: 0 })
    lastKnownWslMappedDrives.set('Z', { share: '\\\\wsl.localhost\\Debian\\home', at: 0 })
    const onDebian = '//wsl.localhost/Debian/home/me/wt'
    await expect(sleep([notFound(onDebian)], { repo: { path: 'W:\\app' } })).resolves.toEqual(
      PAUSED
    )
    await expect(sleep([notFound('Z:\\me\\wt')], { repo })).resolves.toEqual(PAUSED)
    expect(runProcess).not.toHaveBeenCalled()
    expect(lstat).not.toHaveBeenCalled()
  })
})

describe("a chat's refusal", () => {
  it('names the move after the most serious one', async () => {
    const failed = (path: string, refusal: 'chat_running' | 'chat_released_this_run') => ({
      ...slept(path),
      chatFailed: true,
      chatMoveRefusals: [refusal]
    })
    await expect(
      sleep([failed('/a', 'chat_released_this_run'), failed('/b', 'chat_running')])
    ).resolves.toEqual({ failedWorktreeIds: [id('/a'), id('/b')], pauseReason: 'chat_running' })
    await expect(sleep([failed('/a', 'chat_released_this_run')])).resolves.toEqual(
      refused('/a', 'chat_released_this_run')
    )
  })

  it('lists the chats paused without proof', async () => {
    const outcome = {
      ...slept(repoPath),
      receipts: [{ ...local, stoppedSessionIds: ['c1', 'c2'], unprovenSessionIds: ['c2'] }]
    }
    await expect(sleep([outcome])).resolves.toEqual({
      failedWorktreeIds: [],
      unprovenChatIds: ['c2']
    })
  })
})

describe('a project saved through a link', () => {
  it.skipIf(process.platform === 'win32')(
    'is skipped only once the real folder was paused in the same Sleep',
    async () => {
      const link = join(root, 'link')
      symlinkSync(repoPath, link)
      const repo = { path: link }
      await expect(sleep([notFound(link), slept(repoPath)], { repo })).resolves.toEqual(PAUSED)
      await expect(sleep([notFound(link)], { repo })).resolves.toEqual(refused(link))
      // Paused by an earlier attempt, then opened again.
      await expect(
        sleep([notFound(link)], {
          repo,
          pausedIds: [id(repoPath)],
          hasLiveTerminal: (worktreeId) => worktreeId === id(repoPath)
        })
      ).resolves.toEqual(refused(link))
      await expect(
        sleep([notFound(link), { ...slept(repoPath), failure: 'still running' }], { repo })
      ).resolves.toEqual({
        failedWorktreeIds: [id(link), id(repoPath)],
        pauseReason: 'terminal_stop'
      })
    }
  )

  it.skipIf(process.platform === 'win32')(
    'still counts the real folder as paused when only the link needs another attempt',
    async () => {
      const link = join(root, 'link')
      symlinkSync(repoPath, link)
      const refreshTerminals = vi.fn(async () => true).mockResolvedValueOnce(false)
      const attempts: string[][] = []
      const result = await sleepUntilPaused(
        {
          sleepWorkspaces: (ids, pausedIds) => {
            attempts.push([...ids])
            const outcomes = [notFound(link), slept(repoPath)].filter(({ worktreeId }) =>
              ids.includes(worktreeId)
            )
            return sleep(outcomes, { repo: { path: link }, refreshTerminals, pausedIds })
          },
          wait: async () => {}
        },
        [id(link), id(repoPath)]
      )
      expect(result).toEqual(PAUSED)
      expect(attempts).toEqual([[id(link), id(repoPath)], [id(link)]])
    }
  )

  it.skipIf(process.platform === 'win32')(
    'never counts a real folder that keeps failing as paused',
    async () => {
      const link = join(root, 'link')
      symlinkSync(repoPath, link)
      const outcomes = [notFound(link), { ...slept(repoPath), failure: 'still running' }]
      const result = await sleepUntilPaused(
        {
          sleepWorkspaces: (_ids, pausedIds) =>
            sleep(outcomes, { repo: { path: link }, pausedIds }),
          wait: async () => {}
        },
        [id(link), id(repoPath)]
      )
      expect(result.failedWorktreeIds).toEqual([id(link), id(repoPath)])
    }
  )
})

describe('a folder project session', () => {
  it('is skipped only once it is no longer saved', async () => {
    const session = `${repoPath}::workspace:0f8fad5b-d9cb-469f-a165-70867728950e`
    const repo = { kind: 'folder' as const }
    await expect(sleep([notFound(session)], { repo })).resolves.toEqual(PAUSED)
    await expect(
      sleep([notFound(session)], { repo, refreshTerminals: async () => false })
    ).resolves.toEqual(refused(session))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only its presence is read.
    const meta = { [id(session)]: {} as WorktreeMeta }
    await expect(sleep([notFound(session)], { repo, meta })).resolves.toEqual(refused(session))
    await expect(sleep([notFound(repoPath)], { repo })).resolves.toEqual(refused(repoPath))
  })
})

function quiesce(
  path: string,
  sleepWorkspaces: () => ReturnType<typeof sleep>,
  running: { sessionId: string; isAlive: boolean; cwd: null }[]
) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a refused quiesce reads only these.
  const prepared = {
    phase: 'prepared',
    migrationId: 'm-1',
    journalKey: 'removed-workspace-quiesce',
    manifest: { source: { distro: 'Ubuntu' } }
  } as unknown as WslMoveCutover
  return quiesceWslMove(
    prepared,
    { workspaceIds: [id(path)], workspaceKeys: new Set([id(path)]), panes: [] },
    {
      gateInputs: async () => ({
        panes: [],
        chats: [],
        runningAutomationRunIds: [],
        activeDispatchIds: []
      }),
      sleepWorkspaces,
      livePtyIds: () => [],
      captureRestoreHints: () => Promise.resolve(NO_HINTS),
      proveExited: (scope) =>
        proveWslMoveTerminalsExited(
          {
            listSessions: async () => running,
            listFallbackSessions: async () => [],
            savedFolders: async () => ({ folders: [], complete: true }),
            findUnlistedDaemon: async () => null,
            folderPath: () => null,
            terminalName: () => null,
            isScopeFenced: () => true
          },
          scope
        ),
      writeCutover: () => {},
      removeCutover: () => {},
      now: () => new Date(0),
      wait: async () => {}
    }
  )
}

it("still counts a skipped worktree in the move's exit proof", async () => {
  const path = addForgottenWorktree('forgotten')
  const session = { sessionId: `${id(path)}@@0a1b2c3d`, isAlive: true, cwd: null }
  await expect(quiesce(path, () => sleep([notFound(path)]), [session])).resolves.toMatchObject({
    outcome: 'refused',
    reason: 'terminals-live'
  })
})

it("carries the reason out of the move's second Sleep", async () => {
  const path = addWorktree('listed')
  await expect(quiesce(path, () => sleep([notFound(path)]), [])).resolves.toMatchObject({
    reason: 'sleep-failed',
    failedWorktreeIds: [id(path)],
    pauseReason: 'workspace_not_found'
  })
})
