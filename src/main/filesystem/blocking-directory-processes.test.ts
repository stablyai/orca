import { spawn, type ChildProcess } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeWindowsSecurity } from '#shared/secure-storage/windows-security-addon.test-fixture'
import {
  resetWindowsSecurityLoadForTests,
  setWindowsSecurityForTests
} from '#shared/secure-storage/windows-security-addon'
import { findBlockingDirectoryProcesses } from './blocking-directory-processes'
import { describeRemovalFailureWithProcesses } from './host-tree-removal-failure'

const hostPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')

function spawnHiddenCmdInDir(cwd: string): Promise<ChildProcess> {
  const comspec = process.env.ComSpec ?? 'cmd.exe'
  const child = spawn(comspec, ['/d', '/k', 'echo READY'], {
    cwd,
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true
  })
  return new Promise((resolve, reject) => {
    let stdout = ''
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`Timed out waiting for cmd.exe in ${cwd}`))
    }, 10_000)
    child.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
      if (stdout.includes('READY')) {
        clearTimeout(timer)
        resolve(child)
      }
    })
  })
}

async function stopChild(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return
  }
  const exited = new Promise<void>((resolve) => {
    child.once('exit', () => resolve())
  })
  child.kill()
  await exited
}

afterEach(() => {
  if (hostPlatformDescriptor) {
    Object.defineProperty(process, 'platform', hostPlatformDescriptor)
  }
  resetWindowsSecurityLoadForTests()
})

describe('findBlockingDirectoryProcesses on Windows', () => {
  it('filters self PID, deduplicates, prioritizes hintPath, and falls back to bounded BFS for nested locks', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    const scratch = await mkdtemp(join(tmpdir(), 'orca-blocking-procs-unit-'))
    try {
      const root = join(scratch, 'wt')
      const nested = join(root, 'packages', 'app')
      const lockedFile = join(nested, 'file.lock')
      await mkdir(nested, { recursive: true })
      await writeFile(lockedFile, 'busy')

      const queriedBatches: string[][] = []
      const fake = createFakeWindowsSecurity()
      fake.processesUsingPathsAsync = async (paths) => {
        const plain = paths.map((p) => (p.startsWith('\\\\?\\') ? p.slice(4) : p))
        queriedBatches.push(plain)
        if (plain.some((p) => p.toLowerCase().endsWith('file.lock'))) {
          return [
            { pid: process.pid, name: 'node.exe' },
            { pid: 4242, name: 'cmd.exe' },
            { pid: 4242, name: 'cmd.exe' }
          ]
        }
        return [{ pid: process.pid, name: 'node.exe' }]
      }
      setWindowsSecurityForTests(fake)

      // O(1) hintPath lookup avoids walking the directory tree.
      const viaHint = await findBlockingDirectoryProcesses(root, { hintPath: lockedFile })
      expect(viaHint).toEqual([{ pid: 4242, name: 'cmd.exe' }])
      expect(queriedBatches).toHaveLength(1)

      // Without hintPath, BFS locates the nested file lock and excludes self PID.
      queriedBatches.length = 0
      const viaBfs = await findBlockingDirectoryProcesses(root)
      expect(viaBfs).toEqual([{ pid: 4242, name: 'cmd.exe' }])
      expect(queriedBatches.length).toBeGreaterThan(1)

      // Windows EACCES removal failures also inspect and format blocking processes.
      const eacces = Object.assign(new Error('EACCES: permission denied'), {
        code: 'EACCES',
        path: lockedFile,
        syscall: 'unlink'
      })
      const described = await describeRemovalFailureWithProcesses(eacces, root)
      expect(described).toBeInstanceOf(Error)
      if (described instanceof Error) {
        expect(described.message).toContain(
          'Processes still running in this folder: cmd.exe (pid 4242).'
        )
      }
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  })

  it('returns empty on stale addon without processesUsingPathsAsync or aborted signal', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    const fake = createFakeWindowsSecurity()
    fake.hasNativeExport = (name) => name !== 'processesUsingPathsAsync'
    setWindowsSecurityForTests(fake)

    expect(await findBlockingDirectoryProcesses('C:\\worktrees\\demo')).toEqual([])

    fake.hasNativeExport = () => true
    expect(
      await findBlockingDirectoryProcesses('C:\\worktrees\\demo', {
        signal: AbortSignal.abort()
      })
    ).toEqual([])
  })

  it.runIf(process.platform === 'win32')(
    'detects a live cmd.exe holding the root or a subdirectory as CWD without following junctions',
    async () => {
      const scratch = await realpath(await mkdtemp(join(tmpdir(), 'orca-blocking-procs-live-')))
      const root = join(scratch, 'wt')
      const nested = join(root, 'nested', 'dir')
      const junction = join(scratch, 'wt-junction')
      await mkdir(nested, { recursive: true })
      await symlink(root, junction, 'junction')

      let rootCmd: ChildProcess | undefined
      let nestedCmd: ChildProcess | undefined
      try {
        rootCmd = await spawnHiddenCmdInDir(root)
        const rootHolders = await findBlockingDirectoryProcesses(root)
        expect(rootHolders).toContainEqual({ pid: rootCmd.pid, name: 'cmd.exe' })
        // Junction handle opens with FILE_FLAG_OPEN_REPARSE_POINT and must not traverse to target.
        expect(await findBlockingDirectoryProcesses(junction)).toEqual([])
        await stopChild(rootCmd)
        rootCmd = undefined

        nestedCmd = await spawnHiddenCmdInDir(nested)
        const nestedHolders = await findBlockingDirectoryProcesses(root)
        expect(nestedHolders).toContainEqual({ pid: nestedCmd.pid, name: 'cmd.exe' })
      } finally {
        await stopChild(rootCmd)
        await stopChild(nestedCmd)
        await rm(junction, { force: true }).catch(() => {})
        await rm(scratch, { recursive: true, force: true })
      }
    }
  )
})
