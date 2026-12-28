// Only a rooted drive path loses its namespace; a bare volume or drive-relative path stays as typed, so it fails as a non-folder.
import { afterEach, beforeEach, expect, it } from 'vitest'
import { withoutWin32Namespace } from './win32-namespaced-project-path'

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
