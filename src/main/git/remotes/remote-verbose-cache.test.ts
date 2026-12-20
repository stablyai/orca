import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as WindowsPathExecutableModule from '@orca/process-host/windows-path-executable'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ExecFileCaptureModule from '../command-runner/process-capture/exec-file-capture'

const {
  execFileCaptureMock,
  resolveWindowsPathExecutableIfPresentAsyncMock,
  resolveWindowsPathExecutableAsyncMock
} = vi.hoisted(() => ({
  execFileCaptureMock: vi.fn(),
  resolveWindowsPathExecutableIfPresentAsyncMock: vi.fn(),
  resolveWindowsPathExecutableAsyncMock: vi.fn()
}))

vi.mock('@orca/process-host/windows-path-executable', async (importOriginal) => {
  const actual = await importOriginal<typeof WindowsPathExecutableModule>()
  return {
    ...actual,
    resolveWindowsPathExecutableIfPresentAsync: resolveWindowsPathExecutableIfPresentAsyncMock,
    resolveWindowsPathExecutableAsync: resolveWindowsPathExecutableAsyncMock
  }
})

vi.mock('../command-runner/process-capture/exec-file-capture', async (importOriginal) => {
  const actual = await importOriginal<typeof ExecFileCaptureModule>()
  return {
    ...actual,
    execFileCapture: execFileCaptureMock
  }
})

vi.mock('../command-runner/host-routing/windows-host-git-environment', () => ({
  prepareWindowsHostGitEnvironment: () => null
}))

import {
  _resetRemoteNameListingCache,
  isRemoteListingKnownEmpty,
  listCachedRemoteNames,
  readSignedCachedRemoteNames,
  rememberSignedRemoteNames
} from './remote-name-listing'
import { _resetRemoteVerboseCache, readCachedRemoteVerbose } from './remote-verbose-cache'

const originalPlatform = process.platform

describe('readCachedRemoteVerbose Windows Git selection consistency', () => {
  let root: string
  let repoDir: string

  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    root = mkdtempSync(join(tmpdir(), 'orca-remote-verbose-cache-'))
    repoDir = join(root, 'repo')
    mkdirSync(join(repoDir, '.git', 'objects'), { recursive: true })
    mkdirSync(join(repoDir, '.git', 'refs'), { recursive: true })
    writeFileSync(join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/main\n')
    writeFileSync(
      join(repoDir, '.git', 'config'),
      '[core]\n\trepositoryformatversion = 0\n[remote "origin"]\n\turl = https://github.com/stablyai/example.git\n'
    )
    for (const name of [
      'GIT_DIR',
      'GIT_COMMON_DIR',
      'GIT_WORK_TREE',
      'GIT_INDEX_FILE',
      'GIT_CEILING_DIRECTORIES',
      'GIT_OBJECT_DIRECTORY',
      'GIT_ALTERNATE_OBJECT_DIRECTORIES',
      'GIT_REPLACE_REF_BASE',
      'GIT_CONFIG_COUNT',
      'GIT_CONFIG_PARAMETERS',
      'GIT_CONFIG_GLOBAL',
      'GIT_CONFIG_SYSTEM',
      'GIT_CONFIG_NOSYSTEM',
      'PROGRAMDATA'
    ]) {
      vi.stubEnv(name, undefined)
    }
    vi.stubEnv('HOME', root)
    vi.stubEnv('USERPROFILE', root)
    vi.stubEnv('XDG_CONFIG_HOME', join(root, 'xdg'))
    _resetRemoteVerboseCache()
    _resetRemoteNameListingCache()
    execFileCaptureMock.mockReset()
    resolveWindowsPathExecutableIfPresentAsyncMock.mockReset()
    resolveWindowsPathExecutableAsyncMock.mockReset()
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform })
    vi.unstubAllEnvs()
    _resetRemoteVerboseCache()
    _resetRemoteNameListingCache()
    rmSync(root, { recursive: true, force: true })
  })

  it('refuses to cache preferred-Git output under a fallback-Git signature during async cooldown', async () => {
    const preferredGit = 'C:\\PreferredGit\\cmd\\git.exe'
    const fallbackGit = 'C:\\FallbackGit\\cmd\\git.exe'
    const preferredOutput = 'origin\tssh://preferred.example/repo.git (fetch)\n'
    const fallbackOutput = 'origin\tssh://fallback.example/repo.git (fetch)\n'

    // 1. Before-signature sees fallback Git (preferred dir is in async cooldown).
    // 2. A sync lookup repopulated the shared cache with recovered preferred Git, so `git remote -v`
    //    runs preferred Git.
    // 3. Before after-signature, the preferred cache entry expires while cooldown is still active,
    //    so unpinned async lookup would select fallback Git again.
    resolveWindowsPathExecutableIfPresentAsyncMock.mockResolvedValue(fallbackGit)
    resolveWindowsPathExecutableAsyncMock
      .mockResolvedValueOnce(preferredGit)
      .mockResolvedValueOnce(fallbackGit)

    execFileCaptureMock.mockImplementation(
      async (binary: string, _args: string[], options?: { onChildTerminated?: () => void }) => {
        options?.onChildTerminated?.()
        return {
          stdout: binary === preferredGit ? preferredOutput : fallbackOutput,
          stderr: ''
        }
      }
    )

    const first = await readCachedRemoteVerbose(repoDir)
    expect(first).toBe(preferredOutput)
    expect(execFileCaptureMock).toHaveBeenCalledTimes(1)
    expect(execFileCaptureMock).toHaveBeenLastCalledWith(
      preferredGit,
      expect.arrayContaining(['remote', '-v']),
      expect.anything()
    )

    // Subsequent read under fallback Git must NOT hit a poisoned cache entry holding preferredOutput.
    const second = await readCachedRemoteVerbose(repoDir)
    expect(second).toBe(fallbackOutput)
    expect(execFileCaptureMock).toHaveBeenCalledTimes(2)
    expect(execFileCaptureMock).toHaveBeenLastCalledWith(
      fallbackGit,
      expect.arrayContaining(['remote', '-v']),
      expect.anything()
    )

    // Once before-signature, executed binary, and after-signature all agree on fallback Git,
    // the third read hits the signed cache without spawning Git again.
    const third = await readCachedRemoteVerbose(repoDir)
    expect(third).toBe(fallbackOutput)
    expect(execFileCaptureMock).toHaveBeenCalledTimes(2)
  })

  it('also rejects mismatched preferred-vs-fallback caching on the signal-scoped path', async () => {
    const preferredGit = 'C:\\PreferredGit\\cmd\\git.exe'
    const fallbackGit = 'C:\\FallbackGit\\cmd\\git.exe'
    const preferredOutput = 'origin\tssh://preferred-signal.example/repo.git (fetch)\n'
    const fallbackOutput = 'origin\tssh://fallback-signal.example/repo.git (fetch)\n'

    resolveWindowsPathExecutableIfPresentAsyncMock.mockResolvedValue(fallbackGit)
    resolveWindowsPathExecutableAsyncMock
      .mockResolvedValueOnce(preferredGit)
      .mockResolvedValueOnce(fallbackGit)
    execFileCaptureMock.mockImplementation(
      async (binary: string, _args: string[], options?: { onChildTerminated?: () => void }) => {
        options?.onChildTerminated?.()
        return {
          stdout: binary === preferredGit ? preferredOutput : fallbackOutput,
          stderr: ''
        }
      }
    )

    const controller = new AbortController()
    expect(await readCachedRemoteVerbose(repoDir, { signal: controller.signal })).toBe(
      preferredOutput
    )
    expect(await readCachedRemoteVerbose(repoDir, { signal: controller.signal })).toBe(
      fallbackOutput
    )
    expect(execFileCaptureMock).toHaveBeenCalledTimes(2)
  })

  it('binds remote-name listing signatures to the executed Windows Git binary', async () => {
    const preferredGit = 'C:\\PreferredGit\\cmd\\git.exe'
    const fallbackGit = 'C:\\FallbackGit\\cmd\\git.exe'
    resolveWindowsPathExecutableIfPresentAsyncMock.mockResolvedValue(fallbackGit)
    resolveWindowsPathExecutableAsyncMock.mockResolvedValueOnce(preferredGit)
    execFileCaptureMock.mockImplementation(
      async (_binary: string, _args: string[], options?: { onChildTerminated?: () => void }) => {
        options?.onChildTerminated?.()
        return { stdout: '', stderr: '' }
      }
    )

    expect(await listCachedRemoteNames(repoDir)).toEqual([])
    expect(await isRemoteListingKnownEmpty(repoDir)).toBe(false)
    expect((await readSignedCachedRemoteNames(repoDir)).remotes).toBeNull()

    _resetRemoteNameListingCache()
    resolveWindowsPathExecutableAsyncMock.mockResolvedValueOnce(fallbackGit)
    expect(await listCachedRemoteNames(repoDir)).toEqual([])
    expect(await isRemoteListingKnownEmpty(repoDir)).toBe(true)

    _resetRemoteNameListingCache()
    const { configSignature: fallbackSig } = await readSignedCachedRemoteNames(repoDir)
    expect(fallbackSig).toBeDefined()
    await rememberSignedRemoteNames(repoDir, [], fallbackSig, {}, preferredGit)
    expect(await isRemoteListingKnownEmpty(repoDir)).toBe(false)
    await rememberSignedRemoteNames(repoDir, [], fallbackSig, {}, fallbackGit)
    expect(await isRemoteListingKnownEmpty(repoDir)).toBe(true)
  })
})
