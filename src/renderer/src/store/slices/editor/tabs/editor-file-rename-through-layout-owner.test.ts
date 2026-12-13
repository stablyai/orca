import { expect, it, vi } from 'vitest'
import type { WindowLayoutCommand } from '@/runtime/workspace-layout/commands/layout-apply-send'
import { rekeyOpenFilesPatch } from '../file-ids/rekey-open-files-action'
import {
  NOTES_RENAME,
  PLACEMENT_WORKSPACE,
  storeWithPlacedNotesFile
} from '../file-ids/placed-file-rename.test-fixture'
import { renameEditorFilesThroughLayoutOwner } from './editor-file-rename-through-layout-owner'

const sent = vi.hoisted((): { worktreeId: string; command: WindowLayoutCommand }[] => [])

vi.mock('@/runtime/workspace-layout/commands/layout-apply-send', () => ({
  sendLayoutApply: (_state: unknown, worktreeId: string, command: WindowLayoutCommand) => {
    sent.push({ worktreeId, command })
    return true
  }
}))

it('renames the tab in the workspace it is placed in, not only the file owner', () => {
  const store = storeWithPlacedNotesFile()

  const result = renameEditorFilesThroughLayoutOwner(
    store.setState,
    store.getState,
    [NOTES_RENAME],
    undefined,
    rekeyOpenFilesPatch
  )

  expect(result).toEqual({ ok: true })
  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatchObject({
    worktreeId: 'wt-1',
    command: {
      type: 'renameEditorFiles',
      renames: [
        {
          fileId: '/repo/notes.txt',
          newFileId: '/repo/renamed.txt',
          record: { fromFilePath: '/repo/notes.txt' }
        }
      ],
      alsoIn: [
        {
          workspace: PLACEMENT_WORKSPACE,
          renames: [
            {
              fileId: '/repo/notes.txt',
              newFileId: '/repo/renamed.txt',
              view: { file: { filePath: '/repo/renamed.txt', worktreeId: 'wt-1' } }
            }
          ]
        }
      ]
    }
  })
  expect(sent[0].command).not.toHaveProperty(['alsoIn', 0, 'renames', 0, 'record'])
})
