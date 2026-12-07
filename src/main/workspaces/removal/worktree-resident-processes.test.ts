import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as ProcessHost from '@orca/process-host'
import type * as Termination from '../../pty/process-retirement/pty-descendant-termination'
import {
  consentToStop,
  WorkspaceProcessesRefusedError,
  type WorkspaceProcess
} from '../../../shared/worktree/removal/workspace-processes-refusal'
import type { WorkspaceProcessesPolicy } from './worktree-resident-processes'

// Reads of the process table can be pinned to a time after the latest start among given processes, so start-second cases do not depend on the clock.
const pinnedTo = vi.hoisted((): { pids: number[]; afterStartMs: number } => ({
  pids: [],
  afterStartMs: 0
}))
vi.mock('../../pty/process-retirement/pty-descendant-termination', async (importOriginal) => {
  const actual = await importOriginal<typeof Termination>()
  return {
    ...actual,
    readProcessTable: async () => {
      const capture = await actual.readProcessTable()
      const starts = capture.rows
        .filter(({ pid }) => pinnedTo.pids.includes(pid))
        .map(({ startedAt }) => Date.parse(startedAt))
      return starts.length > 0
        ? { ...capture, capturedAtMs: Math.max(...starts) + pinnedTo.afterStartMs }
        : capture
    }
  }
})

// lsof output can be reported as cut off at the size limit, as it is past 32 MiB.
const lsofOutput = vi.hoisted(() => ({ truncated: false }))
vi.mock('@orca/process-host', async (importOriginal) => {
  const actual = await importOriginal<typeof ProcessHost>()
  return {
    ...actual,
    runProcess: async (spec: Parameters<typeof actual.runProcess>[0]) => {
      const result = await actual.runProcess(spec)
      return spec.program === 'lsof' && lsofOutput.truncated
        ? { ...result, outputTruncated: true }
        : result
    }
  }
})

const { assertNoWorktreeResidentProcesses, decodeProcCwd } =
  await import('./worktree-resident-processes')

// A stopped orphan is reaped by its adoptive parent at that parent's pace; a zombie has exited too.
function hasExited(pid: number): boolean {
  const ps = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf-8' })
  // A ps that could not start has no output to read; kill alone then decides.
  const state = ps.error ? '' : ps.stdout.trim()
  if (state !== '') {
    return state.startsWith('Z')
  }
  // No row: reaped, unless ps itself failed. Only ESRCH confirms it; any other answer is not an exit.
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ESRCH'
  }
}

// The shell exits at once, so the sleep is re-parented away from this test like a dev server an agent left behind.
function startOrphan(cwd: string, { ignoreTerm = false } = {}): number {
  const sleep = ignoreTerm ? '(trap "" TERM; exec sleep 60)' : 'sleep 60'
  const pid = execFileSync('sh', ['-c', `${sleep} >/dev/null 2>&1 & echo $!`], {
    cwd,
    encoding: 'utf-8'
  })
  return Number(pid.trim())
}

async function refusedProcesses(
  checkouts: string | readonly string[],
  policy: WorkspaceProcessesPolicy
): Promise<WorkspaceProcess[]> {
  try {
    await assertNoWorktreeResidentProcesses(checkouts, policy, 'local')
    return []
  } catch (error) {
    if (error instanceof WorkspaceProcessesRefusedError) {
      return error.data.processes
    }
    throw error
  }
}

describe.skipIf(process.platform === 'win32')(
  'workspace deletion with processes outside Orca',
  () => {
    const pids: number[] = []
    const cleanupPaths: string[] = []

    afterEach(async () => {
      pinnedTo.pids = []
      pinnedTo.afterStartMs = 0
      lsofOutput.truncated = false
      for (const pid of pids.splice(0)) {
        try {
          process.kill(pid, 'SIGKILL')
        } catch {
          // Already stopped by the test.
        }
      }
      for (const cleanupPath of cleanupPaths.splice(0)) {
        await rm(cleanupPath, { recursive: true, force: true })
      }
    })

    it('refuses only when asked, through a symlinked path, and stops only the processes the user agreed to, even one ignoring SIGTERM', async () => {
      const realRoot = await mkdtemp(path.join(tmpdir(), 'orca-resident-'))
      const linkedRoot = `${realRoot}-link`
      await symlink(realRoot, linkedRoot)
      cleanupPaths.push(linkedRoot, realRoot)
      const worktree = path.join(linkedRoot, 'wt')
      const sibling = path.join(linkedRoot, 'wt-2')
      await mkdir(path.join(worktree, 'apps', 'web'), { recursive: true })
      await mkdir(sibling)
      const stubbornPid = startOrphan(path.join(worktree, 'apps', 'web'), { ignoreTerm: true })
      const otherPid = startOrphan(worktree)
      const siblingPid = startOrphan(sibling)
      pids.push(stubbornPid, otherPid, siblingPid)
      // ps start times have one-second resolution; only processes from an earlier second can be stopped.
      pinnedTo.pids = [stubbornPid, otherPid, siblingPid]
      pinnedTo.afterStartMs = 1_500

      expect(await refusedProcesses(worktree, {})).toEqual([])

      const refused = await refusedProcesses(worktree, { checkWorkspaceProcesses: true })
      expect(refused.map(({ pid }) => pid).sort()).toEqual([stubbornPid, otherPid].sort())

      const stubborn = refused.find(({ pid }) => pid === stubbornPid)
      const stillRefused = await refusedProcesses(worktree, {
        checkWorkspaceProcesses: true,
        stopWorkspaceProcesses: stubborn
          ? [{ pid: stubborn.pid, startedAt: stubborn.startedAt }]
          : []
      })

      expect(stillRefused.map(({ pid }) => pid)).toEqual([otherPid])
      expect(hasExited(siblingPid)).toBe(false)
    })

    it('names the processes of every checkout a removal deletes in one refusal, and its consent stops them all', async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'orca-resident-companions-'))
      cleanupPaths.push(root)
      const [anchor, companion] = [path.join(root, 'web'), path.join(root, 'api')]
      await mkdir(anchor)
      await mkdir(companion)
      const anchorPid = startOrphan(anchor)
      const companionPid = startOrphan(companion)
      pids.push(anchorPid, companionPid)
      pinnedTo.pids = [anchorPid, companionPid]
      pinnedTo.afterStartMs = 1_500

      const refused = await refusedProcesses([anchor, companion], { checkWorkspaceProcesses: true })
      expect(refused.map(({ pid }) => pid).sort()).toEqual([anchorPid, companionPid].sort())

      const stopped = await refusedProcesses([anchor, companion], {
        checkWorkspaceProcesses: true,
        stopWorkspaceProcesses: consentToStop(refused)
      })
      expect(stopped).toEqual([])
      expect(hasExited(companionPid)).toBe(true)
    })

    it('refuses over a process in a workspace whose path holds a backslash, a tab, a control character, or non-ASCII letters', async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'orca-resident-escaped-'))
      cleanupPaths.push(root)
      const worktree = path.join(root, 'wt\\x41\\\t\u0001작업-é')
      await mkdir(worktree)
      const pid = startOrphan(worktree)
      pids.push(pid)
      pinnedTo.pids = [pid]
      pinnedTo.afterStartMs = 1_500

      const refused = await refusedProcesses(worktree, { checkWorkspaceProcesses: true })

      expect(refused.map((resident) => resident.pid)).toEqual([pid])
    })

    it.runIf(process.platform === 'darwin')(
      'stops a proven process in one checkout even when another checkout of the removal has an ambiguous path',
      async () => {
        const root = await mkdtemp(path.join(tmpdir(), 'orca-resident-mixed-'))
        cleanupPaths.push(root)
        const [plain, ambiguous] = [path.join(root, 'web'), path.join(root, 'api^A')]
        await mkdir(plain)
        await mkdir(ambiguous)
        const pid = startOrphan(plain)
        pids.push(pid)
        pinnedTo.pids = [pid]
        pinnedTo.afterStartMs = 1_500

        const refused = await refusedProcesses([plain, ambiguous], {
          checkWorkspaceProcesses: true,
          stopWorkspaceProcesses: 'all'
        })

        expect(refused).toEqual([])
        expect(hasExited(pid)).toBe(true)
      }
    )

    it.runIf(process.platform === 'darwin')(
      'refuses over a process whose lsof path reads the same as the workspace, without stopping it',
      async () => {
        const root = await mkdtemp(path.join(tmpdir(), 'orca-resident-caret-'))
        cleanupPaths.push(root)
        // lsof prints the control character 0x01 as `^A`, which a literal caret and A also print as.
        const worktree = path.join(root, 'wt\u0001')
        const lookalike = path.join(root, 'wt^A')
        await mkdir(worktree)
        await mkdir(lookalike)
        const pid = startOrphan(lookalike)
        pids.push(pid)
        pinnedTo.pids = [pid]
        pinnedTo.afterStartMs = 1_500

        const refused = await refusedProcesses(worktree, {
          checkWorkspaceProcesses: true,
          stopWorkspaceProcesses: 'all'
        })

        expect(refused).toEqual([expect.objectContaining({ pid, identityUnproven: true })])
        expect(hasExited(pid)).toBe(false)
      }
    )

    it('refuses a process that started in the same second as the check without stopping it, and stops it only after a later refusal proves it and the user agrees again', async () => {
      const worktree = await mkdtemp(path.join(tmpdir(), 'orca-resident-new-'))
      cleanupPaths.push(worktree)
      const pid = startOrphan(worktree)
      pids.push(pid)
      pinnedTo.pids = [pid]
      pinnedTo.afterStartMs = 500

      const refused = await refusedProcesses(worktree, {
        checkWorkspaceProcesses: true,
        stopWorkspaceProcesses: 'all'
      })

      expect(refused).toEqual([expect.objectContaining({ pid, identityUnproven: true })])
      expect(hasExited(pid)).toBe(false)
      // Stop Processes and Delete may only name identities a refusal proved; this one must be refused again first.
      expect(consentToStop(refused)).toEqual([])

      // The retry runs in a later second, where the same process is now proven, but it carries no consent for it.
      pinnedTo.afterStartMs = 1_500
      const refusedAgain = await refusedProcesses(worktree, { checkWorkspaceProcesses: true })

      expect(refusedAgain).toEqual([
        { pid, startedAt: refused[0].startedAt, command: refused[0].command }
      ])
      expect(hasExited(pid)).toBe(false)

      const stopped = await refusedProcesses(worktree, {
        checkWorkspaceProcesses: true,
        stopWorkspaceProcesses: consentToStop(refusedAgain)
      })

      expect(stopped).toEqual([])
      expect(hasExited(pid)).toBe(true)
    })
    it.runIf(process.platform === 'darwin')(
      'treats a cut-off lsof listing as unchecked rather than reading its last record',
      async () => {
        const worktree = await mkdtemp(path.join(tmpdir(), 'orca-resident-truncated-'))
        cleanupPaths.push(worktree)
        const pid = startOrphan(worktree)
        pids.push(pid)
        lsofOutput.truncated = true

        expect(await refusedProcesses(worktree, { checkWorkspaceProcesses: true })).toEqual([])
      }
    )
  }
)

it('marks a Linux cwd that is not valid UTF-8 as lossy, since another directory can decode the same', () => {
  expect(decodeProcCwd(Buffer.from('/repo/작업 공간'))).toEqual({ cwd: '/repo/작업 공간' })
  expect(decodeProcCwd(Buffer.from([0x2f, 0x77, 0x74, 0xff]))).toEqual({
    cwd: '/wt\uFFFD',
    lossy: true
  })
})
