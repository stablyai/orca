// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import type { FileChangedPayload } from '#shared/file-watch/file-watch-types'
import type { VisibleFileWatchTarget } from '@/lib/editor/external-changes/watching/editor-visible-file-watch-targets'
import { VisibleFileWatches } from './editor-visible-file-watches'

vi.mock('@/lib/editor/external-changes/watching/editor-host-file-watch', () => ({
  watchHostFile: () => () => {}
}))

afterEach(() => {
  vi.useRealTimers()
})

it("keeps this computer's file events off a paired host's file at the same path", async () => {
  vi.useFakeTimers()
  let emit: (payload: FileChangedPayload) => void = () => {}
  Object.assign(window, {
    api: {
      fs: {
        watchFile: async () => ({ status: 'watching' }),
        unwatchFile: async () => {},
        onFileChanged: (callback: typeof emit) => {
          emit = callback
          return () => {}
        }
      }
    }
  })
  const path = '/home/dev/charts/latency.png'
  const local: VisibleFileWatchTarget = {
    worktreeId: 'local',
    worktreePath: '/home/dev/charts',
    connectionId: undefined,
    runtimeEnvironmentId: null,
    documentPath: path,
    fileId: 'local'
  }
  const host: VisibleFileWatchTarget = {
    ...local,
    worktreeId: 'host',
    runtimeEnvironmentId: 'env-1',
    fileId: 'host',
    holder: {
      worktreeId: 'holder',
      worktreePath: '/home/dev/charts',
      connectionId: undefined,
      runtimeEnvironmentId: 'env-1'
    }
  }
  const reconciled: string[] = []
  const watches = new VisibleFileWatches((_payload, target) => reconciled.push(target.worktreeId))
  watches.sync(
    new Map([
      ['local', local],
      ['host', host]
    ]),
    []
  )
  await vi.advanceTimersByTimeAsync(250)

  emit({ filePath: path, kind: 'delete', snapshot: { state: 'missing' } })
  watches.dispose()

  expect(reconciled).toEqual(['local'])
})
