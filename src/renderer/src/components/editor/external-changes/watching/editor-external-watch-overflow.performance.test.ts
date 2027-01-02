// @vitest-environment happy-dom
// #102873: a resumed workspace watch must not scan all tabs per draft or start every read at once.
import { setImmediate } from 'node:timers/promises'
import { expect, it, vi } from 'vitest'
import { getDiskBaselineSignature } from '#shared/file-write/disk-baseline-signature'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { useAppStore } from '@/store'
import { readEditorRuntimeFileContent } from '@/runtime/files/reads/runtime-file-read-client'
import { reconcileEditorTabsAfterOverflow } from './editor-external-watch-overflow'

vi.mock('@/runtime/files/reads/runtime-file-read-client', () => ({
  readEditorRuntimeFileContent: vi.fn()
}))

it('bounds reads and visits tabs linearly when checking unsaved files after a watch gap', async () => {
  const target = { worktreeId: 'wt', worktreePath: '/repo', runtimeEnvironmentId: 'remote' }
  const initial = useAppStore.getState()
  try {
    for (const size of [100, 1000]) {
      useAppStore.setState(initial, true)
      let visits = 0
      let active = 0
      let peak = 0
      let reads = 0
      const files = Array.from({ length: size }, (_, i): OpenFile => ({
        get id() {
          visits++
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
      useAppStore.setState({ openFiles: files })
      let changed = false
      vi.mocked(readEditorRuntimeFileContent).mockImplementation(async ({ relativePath }) => {
        reads++
        peak = Math.max(peak, ++active)
        await Promise.resolve()
        active--
        return {
          isBinary: false,
          content: changed && (relativePath === '3' || relativePath === '99') ? 'new' : 'saved'
        }
      })
      visits = 0
      reconcileEditorTabsAfterOverflow(target, true)
      await setImmediate()
      expect(reads).toBe(size)
      expect(visits).toBeLessThanOrEqual(size * 10)
      expect(peak).toBeLessThanOrEqual(3)
      expect(useAppStore.getState().openFiles.some((file) => file.externalMutation)).toBe(false)
      if (size === 100) {
        changed = true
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
  } finally {
    useAppStore.setState(initial, true)
  }
})
