import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import { RuntimeFileMutations } from './file-mutations'

vi.mock('./chat-scratch-file-root', () => ({
  resolveRuntimeAuthorizedPath: async (path: string) => path
}))

const dir = mkdtempSync(join(tmpdir(), 'orca-editor-save-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

it('hands a save to what records it only once the write lands', async () => {
  const path = join(dir, 'MEMORY.md')
  writeFileSync(path, 'old\n')
  const recorded: string[] = []
  const beforeEditorSave = vi.fn(async () => (saved: string) => void recorded.push(saved))
  // Untyped mocks: authorization is stubbed above, so the store itself is never read.
  const mutations = new RuntimeFileMutations({
    requireStore: vi.fn(),
    resolveRuntimeFileTarget: vi
      .fn()
      .mockResolvedValue({ worktree: { path: dir }, executionHostId: 'local' }),
    beforeEditorSave
  })
  const save = (content: string, expectedSignature?: string) =>
    mutations.writeFileExplorerFile(
      'wt',
      'MEMORY.md',
      content,
      undefined,
      undefined,
      'local',
      expectedSignature ? { expectedSignature } : undefined
    )

  expect(await save('new\n')).toEqual({ ok: true })
  expect(beforeEditorSave).toHaveBeenCalledWith(path)
  expect(recorded).toEqual(['new\n'])

  expect(await save('newer\n', 'not-the-file')).toMatchObject({ ok: false })
  expect(readFileSync(path, 'utf8')).toBe('new\n')
  expect(recorded).toEqual(['new\n'])
})
