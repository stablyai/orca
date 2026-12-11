import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import type { RpcContext } from '../rpc/core'
import { FILE_MUTATION_METHODS } from '../rpc/methods/files/files-mutation-methods'
import { RuntimeFileMutations } from './file-mutations'

const authorize = vi.hoisted(() => vi.fn(async (path: string) => path))
vi.mock('./chat-scratch-file-root', () => ({ resolveRuntimeAuthorizedPath: authorize }))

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

it("records a MEMORY.md save from the owner, never a teammate's", async () => {
  const path = join(dir, 'MEMORY.md')
  writeFileSync(path, 'old\n')
  const beforeEditorSave = vi.fn(async () => null)
  // Untyped mocks: authorization is stubbed above, so the store itself is never read.
  const mutations = new RuntimeFileMutations({
    requireStore: vi.fn(),
    resolveRuntimeFileTarget: vi
      .fn()
      .mockResolvedValue({ worktree: { path: dir }, executionHostId: 'local' }),
    beforeEditorSave
  })
  const files = { writeFileExplorerFile: mutations.writeFileExplorerFile.bind(mutations) }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these two methods read only writeFileExplorerFile.
  const runtime = files as unknown as RpcContext['runtime']
  const owner: RpcContext = { caller: { kind: 'desktop' }, runtime }
  const teammate: RpcContext = {
    ...owner,
    callerScope: { kind: 'bot-share', botId: 'b1', accountId: 'acct-mate', workspaceTier: true }
  }
  type Handler = (params: object, context: RpcContext) => Promise<unknown>
  const handle = (name: string, params: object, context: RpcContext) => {
    const method = FILE_MUTATION_METHODS.find((entry) => entry.name === name)!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both methods take these params; the array only loses each method's own type.
    const handler = method.handler as Handler
    return handler(params, context)
  }
  const write = {
    worktree: 'wt',
    relativePath: 'MEMORY.md',
    content: 'new\n',
    expectedExecutionHostId: 'local'
  }
  const guarded = { ...write, diskPrecondition: { expectedSignature: 'not-the-file' } }

  await handle('files.write', write, teammate)
  await handle('files.writeIfUnchanged', guarded, teammate)
  expect(beforeEditorSave).not.toHaveBeenCalled()

  await handle('files.write', write, owner)
  expect(beforeEditorSave).toHaveBeenCalledWith(path)
})

it('reads nothing for a save whose path is not authorized', async () => {
  authorize.mockRejectedValueOnce(new Error('Access denied'))
  const beforeEditorSave = vi.fn(async () => null)
  // Untyped mocks: authorization is stubbed above, so the store itself is never read.
  const mutations = new RuntimeFileMutations({
    requireStore: vi.fn(),
    resolveRuntimeFileTarget: vi
      .fn()
      .mockResolvedValue({ worktree: { path: dir }, executionHostId: 'local' }),
    beforeEditorSave
  })

  await expect(
    mutations.writeFileExplorerFile('wt', 'MEMORY.md', 'new\n', undefined, undefined, 'local')
  ).rejects.toThrow('Access denied')
  expect(beforeEditorSave).not.toHaveBeenCalled()
})
