import type * as fsPromises from 'node:fs/promises'
import { expect, it, vi } from 'vitest'
import type { WslMappedDriveAnswer } from '../../../wsl/filesystem/wsl-mapped-drive-last-known'
import { areSafeCleanupPaths, isSafeCleanupPath } from './folder-presence'
import { checkStillIdleInGoneFolder, isChatStillIdleInGoneFolder } from './transcript-last-cwd'

const touched: string[] = []
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof fsPromises>()
  const spy =
    <A extends unknown[], R>(fn: (...args: A) => R) =>
    (...args: A): R => {
      touched.push(String(args[0]))
      return fn(...args)
    }
  return { ...real, stat: spy(real.stat), open: spy(real.open), lstat: spy(real.lstat) }
})

const NOW = 1_000_000_000
const WSL_SHARE = '\\\\wsl.localhost\\Ubuntu\\home\\me'

it('lets cleanup touch only paths whose drive is proven outside WSL', () => {
  vi.useFakeTimers({ now: NOW })
  const answers: WslMappedDriveAnswer[] = [
    { letter: 'D', share: null, at: NOW - 1_000, lookup: 'read' },
    { letter: 'E', share: null, at: NOW - 6 * 60_000, lookup: 'read' },
    { letter: 'F', share: WSL_SHARE, at: NOW - 1_000, lookup: 'read' },
    { letter: 'G', share: null, at: NOW - 1_000, lookup: 'failed' },
    { letter: 'H', share: null, at: NOW + 60_000, lookup: 'read' }
  ]
  const cases: [string, boolean][] = [
    ['C:\\Users\\me\\.claude\\projects\\a.jsonl', true],
    ['c:/work/wt', true],
    ['/home/me/work/wt', true],
    ['\\\\server\\share\\wt', true],
    ['d:\\work\\wt', true],
    ['E:\\work\\wt', false],
    ['F:\\work\\wt', false],
    ['G:\\work\\wt', false],
    ['H:\\work\\wt', false],
    ['K:\\work\\wt', false],
    ['D:work\\wt', false],
    ['D:', false],
    ['C:', false],
    ['\\\\?\\C:\\work\\wt', false],
    ['\\\\.\\D:\\work\\wt', false],
    [`${WSL_SHARE}\\wt`, false],
    ['\\\\wsl$\\Ubuntu\\home\\me\\wt', false]
  ]
  expect(cases.map(([path]) => [path, isSafeCleanupPath(path, answers)])).toEqual(cases)
  // A cold cache: only the system drive and non-drive paths pass.
  expect(isSafeCleanupPath('C:\\work\\wt', undefined)).toBe(true)
  expect(isSafeCleanupPath('D:\\work\\wt', undefined)).toBe(false)
  expect(areSafeCleanupPaths(['C:\\work\\wt', 'D:\\a.jsonl'], answers)).toBe(true)
  expect(areSafeCleanupPaths(['C:\\work\\wt', 'E:\\a.jsonl'], answers)).toBe(false)
  expect(areSafeCleanupPaths(['C:\\work\\wt', null], answers)).toBe(false)
  vi.useRealTimers()
})

it('keeps a transcript on an unverified drive without touching it at deletion time', async () => {
  const readLastCwd = vi.fn(async () => 'C:\\work\\gone')
  for (const filePath of [
    '\\\\wsl.localhost\\Ubuntu\\home\\me\\.claude\\projects\\a.jsonl',
    'K:\\claude\\projects\\a.jsonl'
  ]) {
    expect(await checkStillIdleInGoneFolder(filePath, 'key', NOW, readLastCwd)).toBe('unreadable')
    expect(await isChatStillIdleInGoneFolder(filePath, 'key', NOW)).toBe(false)
  }
  expect(readLastCwd).not.toHaveBeenCalled()
  expect(touched).toEqual([])
})
