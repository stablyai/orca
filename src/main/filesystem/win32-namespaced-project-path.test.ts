// Only a rooted drive path loses its namespace; a bare volume or drive-relative path stays as typed, so it fails as a non-folder.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { withoutDotSegments, withoutWin32Namespace } from './win32-namespaced-project-path'

const platform = process.platform

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

it.each([
  ['\\\\.\\C:\\x', 'C:\\x'],
  ['\\\\.\\C:', '\\\\.\\C:'],
  ['\\\\?\\C:foo', '\\\\?\\C:foo']
])('canonicalises %s as %s', (requested, stored) => {
  expect(withoutWin32Namespace(requested)).toBe(stored)
})

it.each([
  ['C:\\a\\link\\..\\proj', 'C:\\a\\proj'],
  ['\\\\wsl.localhost\\Ubuntu\\a\\.\\link\\..\\proj', '\\\\wsl.localhost\\Ubuntu\\a\\proj'],
  ['\\\\server\\share\\..\\proj', '\\\\server\\share\\proj'],
  ['C:/a/..b/proj', 'C:/a/..b/proj']
])('saves %s as %s', async (requested, stored) => {
  expect(await withoutDotSegments(requested)).toBe(stored)
})

it.skipIf(platform === 'win32')('follows a link before its `..` off Windows', async () => {
  Object.defineProperty(process, 'platform', { value: platform })
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dotted-path-')))
  try {
    mkdirSync(join(root, 'a/proj'), { recursive: true })
    mkdirSync(join(root, 'other/deep'), { recursive: true })
    mkdirSync(join(root, 'other/proj'))
    symlinkSync(join(root, 'other/deep'), join(root, 'a/link'))
    expect(await withoutDotSegments(`${root}/a/link/../proj`)).toBe(join(root, 'other/proj'))
    expect(await withoutDotSegments(`${root}/a/../gone`)).toBe(`${root}/a/../gone`)
    expect(await withoutDotSegments(join(root, 'a/link'))).toBe(join(root, 'a/link'))
    symlinkSync(join(root, 'other'), `${root}/name\\..`)
    expect(await withoutDotSegments(`${root}/name\\..`)).toBe(`${root}/name\\..`)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
