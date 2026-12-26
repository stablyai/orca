import { expect, it } from 'vitest'
import { fileShareParamsSchema } from './bridge-file-share-params'

it('requires a grant for an absolute ZIP and rejects ambiguous workspace and artifact requests', () => {
  const file = { action: 'open', worktreeId: 'wt', absolutePath: '/tmp/export.zip' }
  const granted = { ...file, grantId: 'grant' }
  expect(fileShareParamsSchema.parse(granted)).toEqual(granted)
  expect(fileShareParamsSchema.safeParse(file).success).toBe(false)
  expect(fileShareParamsSchema.safeParse({ ...granted, relativePath: 'other.zip' }).success).toBe(
    false
  )
  expect(
    fileShareParamsSchema.safeParse({ ...granted, absolutePath: '/tmp/export.txt' }).success
  ).toBe(false)
})
