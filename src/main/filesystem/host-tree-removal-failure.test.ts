import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CheckoutIdentityRefusal } from '../../shared/worktree/removal/removal'
import {
  formatBlockingDirectoryProcesses,
  parseLsofCwdOutput
} from './blocking-directory-processes'
import { removeUnregisteredHostCheckout } from './host-tree-removal'
import {
  describeRemovalFailure,
  describeRemovalFailureWithProcesses
} from './host-tree-removal-failure'

const hostPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
const onPlatform = (value: NodeJS.Platform) => Object.defineProperty(process, 'platform', { value })

function messageFor(code: string, syscall: string, path: string): string {
  const failure = describeRemovalFailure(
    Object.assign(new Error(`${code}: ${syscall}`), { code, syscall, path })
  )
  return failure instanceof Error ? failure.message : ''
}

describe('describeRemovalFailure', () => {
  afterEach(() => hostPlatform && Object.defineProperty(process, 'platform', hostPlatform))

  it('names the folder a POSIX user cannot change instead of blaming another program', () => {
    onPlatform('linux')
    expect(messageFor('EACCES', 'unlink', '/w/sub/__pycache__/x.pyc')).toBe(
      '/w/sub/__pycache__/x.pyc could not be deleted: you do not have permission to change /w/sub/__pycache__ (it may be owned by another user). Change its owner or permissions, then delete again.'
    )
    expect(messageFor('EACCES', 'scandir', '/w/sub/private')).toContain(
      'you do not have permission to change /w/sub/private ('
    )
    expect(messageFor('EACCES', 'open', '/w/.git')).toBe(
      '/w/.git could not be deleted: permission denied. Check the owner and permissions of it and its folders, then delete again.'
    )
    expect(messageFor('EPERM', 'unlink', '/w/locked.txt')).toBe(
      '/w/locked.txt could not be deleted; it may be locked or owned by another user. Unlock it or change its owner, then delete again.'
    )
  })

  it('keeps the read-only or open-file advice on Windows', () => {
    onPlatform('win32')
    expect(messageFor('EACCES', 'unlink', 'C:\\w\\sub\\x.pyc')).toBe(
      'C:\\w\\sub\\x.pyc could not be deleted; it may be read-only or open in another program. Close any program using it and delete again.'
    )
  })
})

describe('blocking-directory-processes and markerless ENOTEMPTY reporting', () => {
  it('parses macOS lsof cwd output while filtering sibling prefixes and self PID', () => {
    const sample = [
      'p100',
      'cnode',
      'n/ws/wt',
      'p101',
      'cvite',
      'n/ws/wt/packages/app',
      'p102',
      'cnode',
      'n/ws/wt-other',
      'p999',
      'corca',
      'n/ws/wt',
      'p103',
      'cesbuild',
      'n/ws/wt/dist',
      'p104',
      'ctsc',
      'n/ws/wt'
    ].join('\n')

    const parsed = parseLsofCwdOutput(sample, ['/ws/wt/'], 999)
    expect(parsed).toEqual([
      { pid: 100, name: 'node' },
      { pid: 101, name: 'vite' },
      { pid: 103, name: 'esbuild' },
      { pid: 104, name: 'tsc' }
    ])
    expect(formatBlockingDirectoryProcesses(parsed)).toBe(
      'node (pid 100), vite (pid 101), esbuild (pid 103), and 1 more'
    )
  })

  it('preserves generic ENOTEMPTY errors without mislabeling non-worktree directories', async () => {
    const raw = Object.assign(new Error('ENOTEMPTY: directory not empty'), {
      code: 'ENOTEMPTY',
      path: '/non-worktree/profile'
    })
    const described = await describeRemovalFailureWithProcesses(raw, '/non-worktree/profile')
    expect(described).toBeInstanceOf(Error)
    expect(described).toMatchObject({ code: 'ENOTEMPTY', path: '/non-worktree/profile' })
    expect(described instanceof Error ? described.message : '').not.toContain(
      'is no longer a Git worktree'
    )
  })

  it.skipIf(process.platform === 'win32')(
    'reports non-empty markerless folder honestly instead of misclassifying it as a different checkout and names live Linux cwd holders',
    async () => {
      const scratch = await realpath(await mkdtemp(join(tmpdir(), 'orca-enotempty-')))
      const leftover = join(scratch, 'wt')
      await mkdir(join(leftover, 'sub'), { recursive: true })
      await writeFile(join(leftover, 'sub', 'vite.tmp'), 'busy\n')
      const holder =
        process.platform === 'linux'
          ? spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
              cwd: join(leftover, 'sub'),
              stdio: 'ignore'
            })
          : null
      try {
        const error = await removeUnregisteredHostCheckout(leftover, undefined, {
          forbidAnyMarker: true,
          requireMarker: true
        }).catch((err: unknown) => err)

        expect(error).toBeInstanceOf(Error)
        expect(error).not.toBeInstanceOf(CheckoutIdentityRefusal)
        const message = error instanceof Error ? error.message : ''
        expect(message).not.toContain('A different checkout is now at')
        expect(message).toContain(`${leftover} is no longer a Git worktree and files remain`)
        expect(message).toContain('retry deletion to finish cleanup')
        if (holder?.pid) {
          expect(message).toContain(`Processes still running in this folder:`)
          expect(message).toContain(`(pid ${holder.pid})`)
          expect(message).not.toContain(`MainThread (pid ${holder.pid})`)
        }
        expect(existsSync(join(leftover, 'sub', 'vite.tmp'))).toBe(true)

        // A recreated directory with a different root inode must still raise CheckoutIdentityRefusal.
        await expect(
          removeUnregisteredHostCheckout(leftover, undefined, {
            forbidAnyMarker: true,
            requireMarker: true,
            expectedRoot: '0:0'
          })
        ).rejects.toBeInstanceOf(CheckoutIdentityRefusal)
      } finally {
        holder?.kill('SIGKILL')
        await rm(scratch, { recursive: true, force: true })
      }
    }
  )
})
