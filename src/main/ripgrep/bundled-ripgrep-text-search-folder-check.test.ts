import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runBundledRipgrepTextSearch } from './bundled-ripgrep-text-search'

const realFolderUnderRoot = vi.hoisted(() => vi.fn<() => Promise<string>>())
vi.mock('../filesystem/real-folder-under-root', () => ({ realFolderUnderRoot }))

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-search-folder-'))
  mkdirSync(join(root, 'app'))
  writeFileSync(join(root, 'app', 'a.txt'), 'needle\n')
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(root, { recursive: true })
})

function searchApp(signal?: AbortSignal) {
  return runBundledRipgrepTextSearch({
    options: { query: 'needle', rootPath: root, includePattern: 'app/**' },
    rootPath: root,
    resultRootPath: root,
    signal,
    onSpawn: () => () => undefined
  })
}

it('still searches when the folder check fails', async () => {
  realFolderUnderRoot.mockRejectedValue(new Error('ENOENT'))
  expect((await searchApp()).totalMatches).toBe(1)
})

it('still searches when the folder check stalls', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  realFolderUnderRoot.mockClear().mockReturnValue(new Promise(() => {}))
  const result = searchApp()
  await vi.waitFor(() => expect(realFolderUnderRoot).toHaveBeenCalled())
  vi.advanceTimersByTime(2_000)
  vi.useRealTimers()
  expect((await result).totalMatches).toBe(1)
})

it('can be cancelled while the folder check stalls', async () => {
  realFolderUnderRoot.mockClear().mockReturnValue(new Promise(() => {}))
  const controller = new AbortController()
  const result = searchApp(controller.signal)
  await vi.waitFor(() => expect(realFolderUnderRoot).toHaveBeenCalled())
  controller.abort(new Error('cancelled'))
  await expect(result).rejects.toThrow('cancelled')
})
