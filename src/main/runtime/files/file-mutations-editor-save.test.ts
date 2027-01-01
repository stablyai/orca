import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import { diskSignatureOfUtf8 } from '../../filesystem/local-file-io/utf8-disk-signature'
import { RuntimeFileMutations } from './file-mutations'

const authorize = vi.hoisted(() => vi.fn(async (path: string) => path))
vi.mock('./chat-scratch-file-root', () => ({ resolveRuntimeAuthorizedPath: authorize }))

const dir = mkdtempSync(join(tmpdir(), 'orca-editor-save-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

it('takes what a save replaced under the lock its guarded write holds', async () => {
  const path = join(dir, 'MEMORY.md')
  const [both, one] = ['a\nb\n', 'a\n']
  writeFileSync(path, both)
  const replaced: [string, string][] = []
  let otherStarted = false
  let entered = (): void => {}
  const hookEntered = new Promise<void>((resolve) => (entered = resolve))
  let release = (): void => {}
  const released = new Promise<void>((resolve) => (release = resolve))
  const beforeEditorSave = vi.fn(async (file: string) => {
    const before = readFileSync(file, 'utf8')
    // Holds only the stale save, and only while it alone is running.
    if (!otherStarted) {
      entered()
      await released
    }
    return (saved: string) => void replaced.push([before, saved])
  })
  // Untyped mocks: authorization is stubbed above, so the store itself is never read.
  const mutations = new RuntimeFileMutations({
    requireStore: vi.fn(),
    resolveRuntimeFileTarget: vi
      .fn()
      .mockResolvedValue({ worktree: { path: dir }, executionHostId: 'local' }),
    beforeEditorSave
  })
  const save = async (content: string, baseline: string) =>
    mutations.writeFileExplorerFile('wt', 'MEMORY.md', content, undefined, undefined, 'local', {
      expectedSignature: await diskSignatureOfUtf8(Buffer.from(baseline))
    })

  // A save whose baseline is stale, then one that replaces the file it checked.
  const stale = save(both, one)
  await Promise.race([stale, hookEntered])
  otherStarted = true
  await save(one, both)
  release()
  await stale

  // Each recorded save replaced what the save before it wrote.
  expect(replaced.map(([before]) => before)).toEqual([
    both,
    ...replaced.slice(0, -1).map(([, saved]) => saved)
  ])
})

it('treats a replayed rename operationId as already completed without moving a new file at the old path', async () => {
  const subDir = mkdtempSync(join(dir, 'rename-op-'))
  const oldPath = join(subDir, 'old.txt')
  const newPath = join(subDir, 'new.txt')
  writeFileSync(oldPath, 'original')

  const mutations = new RuntimeFileMutations({
    requireStore: vi.fn(),
    resolveRuntimeFileTarget: vi
      .fn()
      .mockResolvedValue({ worktree: { path: subDir }, executionHostId: 'local' })
  })
  const opId = 'rename-op-0000000000000001'

  expect(
    await mutations.renameFileExplorerPath(
      'wt',
      'old.txt',
      'new.txt',
      undefined,
      undefined,
      'local',
      opId
    )
  ).toEqual({ ok: true })
  expect(readFileSync(newPath, 'utf8')).toBe('original')

  // Simulate a new unrelated file created at the old path and the renamed file moved away.
  rmSync(newPath)
  writeFileSync(oldPath, 'replacement')

  expect(
    await mutations.renameFileExplorerPath(
      'wt',
      'old.txt',
      'new.txt',
      undefined,
      undefined,
      'local',
      opId
    )
  ).toEqual({ ok: true })
  expect(readFileSync(oldPath, 'utf8')).toBe('replacement')
  await expect(
    mutations.renameFileExplorerPath(
      'wt',
      'old.txt',
      'other.txt',
      undefined,
      undefined,
      'local',
      opId
    )
  ).rejects.toThrow('different path')
})

it('clears a failed rename operationId so a later retry can run', async () => {
  const subDir = mkdtempSync(join(dir, 'rename-op-fail-'))
  const mutations = new RuntimeFileMutations({
    requireStore: vi.fn(),
    resolveRuntimeFileTarget: vi
      .fn()
      .mockResolvedValue({ worktree: { path: subDir }, executionHostId: 'local' })
  })
  const opId = 'rename-op-0000000000000002'

  await expect(
    mutations.renameFileExplorerPath(
      'wt',
      'missing.txt',
      'dest.txt',
      undefined,
      undefined,
      'local',
      opId
    )
  ).rejects.toThrow()

  writeFileSync(join(subDir, 'missing.txt'), 'now-present')
  expect(
    await mutations.renameFileExplorerPath(
      'wt',
      'missing.txt',
      'dest.txt',
      undefined,
      undefined,
      'local',
      opId
    )
  ).toEqual({ ok: true })
  expect(readFileSync(join(subDir, 'dest.txt'), 'utf8')).toBe('now-present')
})
