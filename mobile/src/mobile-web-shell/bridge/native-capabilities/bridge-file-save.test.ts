import { expect, it } from 'vitest'
import { fileSaveParamsSchema } from './bridge-file-save'

it('treats a drive-like name as a literal filename only on POSIX worktrees', () => {
  const request = { action: 'open', relativePath: 'C:\\notes.bin' }
  const posix = { ...request, worktreeId: 'repo::/work' }
  expect(fileSaveParamsSchema.parse(posix)).toEqual(posix)
  expect(fileSaveParamsSchema.safeParse({ ...request, worktreeId: 'repo::C:/work' }).success).toBe(
    false
  )
  expect(fileSaveParamsSchema.safeParse({ ...posix, relativePath: '../notes.bin' }).success).toBe(
    false
  )
})
