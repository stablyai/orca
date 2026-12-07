import { stat } from 'node:fs/promises'
import type * as NodePath from 'node:path'
import { expect, it, vi } from 'vitest'
import { attachmentDialogDefaultPath } from './attachment-dialog-default-path'

vi.mock('node:path', async () => {
  const actual = await vi.importActual<typeof NodePath>('node:path')
  return { ...actual.win32, default: actual.win32 }
})
vi.mock('node:fs/promises', () => ({ stat: vi.fn() }))

it('rejects network shares and device namespaces before probing a Windows path', async () => {
  for (const path of ['//server/share', '//?/UNC/server/share', '//./UNC/server/share']) {
    expect(await attachmentDialogDefaultPath(path)).toBeUndefined()
  }
  expect(stat).not.toHaveBeenCalled()
})
