import type * as NodePath from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { createCwdContainment } from './caller-cwd-containment'

const disk = vi.hoisted(() => ({ opened: new Array<string>(), links: new Map<string, string>() }))
vi.mock('node:path', async (original) => {
  const { win32 } = await original<typeof NodePath>()
  return { ...win32, default: win32 }
})
vi.mock('#shared/file-access/real-path-sync', () => ({
  resolveRealPathSync: (path: string) => {
    disk.opened.push(path)
    return disk.links.get(path) ?? path
  }
}))

const APP = String.raw`\\wsl.localhost\Ubuntu\home\u\app`

beforeEach(() => {
  disk.opened.length = 0
  disk.links.clear()
})

it('never opens a workspace in a distro the caller is not in, which would start it', () => {
  const contains = createCwdContainment(String.raw`C:\one\src`, 'local')

  expect(contains(APP, true)).toBeNull()
  expect(contains(String.raw`\\wsl$\Debian\home\u\app`, true)).toBeNull()
  expect(contains(String.raw`C:\one`, true)).not.toBeNull()

  expect(disk.opened).toEqual([String.raw`C:\one\src`, String.raw`C:\one`])
})

it.each([
  ['the other share name and distro case', String.raw`\\wsl$\ubuntu\home\u\app\src`, undefined],
  ['a drive letter mapped to the distro', String.raw`U:\home\u\app\src`, `${APP}\\src`]
])('finds the workspace from %s', (_name, cwd, real) => {
  if (real) {
    disk.links.set(cwd, real)
  }

  expect(createCwdContainment(cwd, 'local')(APP, true)).toBe('//wsl/ubuntu/home/u/app')
})
