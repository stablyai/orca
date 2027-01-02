// @vitest-environment happy-dom
// #102873: a resumed workspace watch must not scan all tabs per draft or start every read at once.
import { setImmediate } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { getDiskBaselineSignature } from '#shared/file-write/disk-baseline-signature'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { useAppStore } from '@/store'
import { readEditorRuntimeFileContent } from '@/runtime/files/reads/runtime-file-read-client'
import { scheduleEditorChangedOnDiskMark } from './editor-external-watch-disk-verification'
import { reconcileEditorTabsAfterOverflow } from './editor-external-watch-overflow'

vi.mock('@/runtime/files/reads/runtime-file-read-client', () => ({
  readEditorRuntimeFileContent: vi.fn()
}))

const original = useAppStore.getState()
const target = {
  worktreeId: 'wt',
  worktreePath: '/repo',
  runtimeEnvironmentId: 'remote',
  connectionId: undefined
}
const saved = { content: 'saved', isBinary: false } as const
const changed = { content: 'changed', isBinary: false } as const

function drafts(count: number, visit?: () => void): OpenFile[] {
  return Array.from({ length: count }, (_, i) => ({
    get id() {
      visit?.()
      return String(i)
    },
    worktreeId: 'wt',
    runtimeEnvironmentId: 'remote',
    relativePath: String(i),
    filePath: `/repo/${i}`,
    language: 'plaintext',
    mode: 'edit',
    isDirty: true,
    lastKnownDiskSignature: getDiskBaselineSignature('saved')
  }))
}

afterEach(() => {
  useAppStore.setState(original, true)
  vi.mocked(readEditorRuntimeFileContent).mockReset()
})

it('bounds reads and visits tabs linearly when checking unsaved files after a watch gap', async () => {
  for (const size of [100, 1000]) {
    useAppStore.setState(original, true)
    let visits = 0
    let active = 0
    let peak = 0
    let reads = 0
    const files = drafts(size, () => visits++)
    useAppStore.setState({ openFiles: files })
    let changeTwo = false
    vi.mocked(readEditorRuntimeFileContent).mockImplementation(async ({ relativePath }) => {
      reads++
      peak = Math.max(peak, ++active)
      await Promise.resolve()
      active--
      return changeTwo && (relativePath === '3' || relativePath === '99') ? changed : saved
    })
    visits = 0
    reconcileEditorTabsAfterOverflow(target, true)
    await setImmediate()
    expect(reads).toBe(size)
    expect(visits).toBeLessThanOrEqual(size * 10)
    expect(peak).toBeLessThanOrEqual(3)
    expect(useAppStore.getState().openFiles.some((file) => file.externalMutation)).toBe(false)
    if (size === 100) {
      changeTwo = true
      reconcileEditorTabsAfterOverflow(target, true)
      await setImmediate()
      expect(
        useAppStore
          .getState()
          .openFiles.filter((file) => file.externalMutation === 'changed')
          .map((file) => file.id)
      ).toEqual(['3', '99'])
    }
  }
})

it('bounds reads across ten overlapping resumes with rotating tab order', async () => {
  let files = drafts(100)
  const paths = new Set<string>()
  const waiting: (() => void)[] = []
  let reads = 0
  let peak = 0
  let active = 0
  let hold = true
  vi.mocked(readEditorRuntimeFileContent).mockImplementation(async ({ relativePath }) => {
    if (relativePath) {
      paths.add(relativePath)
    }
    reads++
    peak = Math.max(peak, ++active)
    if (hold) {
      await new Promise<void>((resolve) => waiting.push(resolve))
    }
    active--
    return saved
  })
  for (let i = 0; i < 10; i++) {
    useAppStore.setState({ openFiles: files })
    reconcileEditorTabsAfterOverflow(target, true)
    await setImmediate()
    waiting.shift()?.()
    await setImmediate()
    files = files.slice(5).concat(files.slice(0, 5))
  }
  hold = false
  waiting.forEach((release) => release())
  await setImmediate()
  expect(peak).toBeLessThanOrEqual(3)
  expect(paths.size).toBe(files.length)
  expect(reads).toBeLessThanOrEqual(2 * files.length)
})

it('keeps a newer single-file warning when an older queued check would fail', async () => {
  useAppStore.setState({ openFiles: drafts(4) })
  const slots = Promise.withResolvers<void>()
  const update = Promise.withResolvers<void>()
  let seen = false
  vi.mocked(readEditorRuntimeFileContent).mockImplementation(async ({ relativePath }) => {
    if (relativePath !== '3') {
      await slots.promise
      return saved
    }
    if (seen) {
      throw new Error('resume read failed')
    }
    seen = true
    await update.promise
    return changed
  })
  reconcileEditorTabsAfterOverflow(target, true)
  await setImmediate()
  scheduleEditorChangedOnDiskMark(target, { ...target, relativePath: '3' }, ['3'])
  slots.resolve()
  await setImmediate()
  update.resolve()
  await setImmediate()
  expect(useAppStore.getState().openFiles[3].externalMutation).toBe('changed')
})

it('checks another server even while the first server never answers', async () => {
  const files = drafts(4)
  files[3].runtimeEnvironmentId = 'other'
  useAppStore.setState({ openFiles: files })
  const stalled = Promise.withResolvers<void>()
  vi.mocked(readEditorRuntimeFileContent).mockImplementation(async ({ relativePath }) => {
    if (relativePath === '3') {
      return changed
    }
    await stalled.promise
    return saved
  })
  try {
    reconcileEditorTabsAfterOverflow(target, true)
    reconcileEditorTabsAfterOverflow({ ...target, runtimeEnvironmentId: 'other' }, true)
    await setImmediate()
    expect(useAppStore.getState().openFiles[3].externalMutation).toBe('changed')
  } finally {
    stalled.resolve()
    await setImmediate()
  }
})
