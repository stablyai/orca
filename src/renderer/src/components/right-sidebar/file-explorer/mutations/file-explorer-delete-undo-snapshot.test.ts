import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import {
  installRuntimeFileClientEnvironment,
  runtimeEnvironmentCall
} from '@/runtime/files/runtime-file-client-test-harness'
import {
  dirEntryPageAfter,
  dirListingTooLargeForRemoteMessage
} from '../../../../../../shared/file-listing/file-dir-page'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { FileDirRead } from '../../../../../../shared/rpc-contract/filesystem/files-params'
import { readDeleteUndoSnapshot } from './file-explorer-delete-undo-snapshot'

installRuntimeFileClientEnvironment()

afterEach(() => useAppStore.setState(useAppStore.getInitialState(), true))

const CONTEXT = {
  target: { kind: 'environment' as const, environmentId: 'host' },
  worktreeId: 'wt-1',
  worktreePath: '/repo'
}
const searchRow = (name: string) => ({ path: `/repo/big/${name}`, relativePath: `big/${name}` })
const PLAIN = searchRow('file-07000.md')
const LINK = searchRow('file-07001.md')

/** A host whose `big` folder is too large for one reply; `paged` is false for an older build. */
function serveBigFolder({ paged }: { paged: boolean }): void {
  const entries = Array.from({ length: 12_000 }, (_, index) => ({
    name: `file-${String(index).padStart(5, '0')}.md`,
    isDirectory: false,
    isSymlink: index === 7001
  }))
  useAppStore.setState({
    runtimeStatusByEnvironmentId: new Map([
      [
        'host',
        {
          checkedAt: 1,
          status: {
            runtimeId: 'remote-runtime',
            rendererGraphEpoch: 0,
            graphStatus: 'ready',
            authoritativeWindowId: null,
            liveTabCount: 0,
            liveLeafCount: 0,
            capabilities: paged ? ['files.readDir.paged.v1'] : []
          }
        }
      ]
    ])
  })
  runtimeEnvironmentCall.mockImplementation(({ method, params }) => {
    const ok = (result: unknown) => ({
      id: 'rpc',
      ok: true,
      result,
      _meta: { runtimeId: 'remote-runtime' }
    })
    if (method === 'files.stat') {
      return Promise.resolve(ok({ size: 6, mtime: 1, isDirectory: false }))
    }
    if (method !== 'files.readDir') {
      return Promise.resolve(ok({ content: 'notes\n', isBinary: false, truncated: false }))
    }
    const { after, limit } = FileDirRead.parse(params)
    if (paged && limit !== undefined) {
      return Promise.resolve(ok(dirEntryPageAfter(entries, after, limit)))
    }
    return Promise.resolve({
      id: 'rpc',
      ok: false,
      error: { code: 'runtime_error', message: dirListingTooLargeForRemoteMessage(entries.length) },
      _meta: { runtimeId: 'remote-runtime' }
    })
  })
}

it('tells a plain file from a link in a remote folder too big to list whole', async () => {
  serveBigFolder({ paged: true })

  expect((await readDeleteUndoSnapshot(CONTEXT, PLAIN))?.content).toBe('notes\n')
  expect(await readDeleteUndoSnapshot(CONTEXT, LINK)).toBeNull()
})

it('keeps Undo on a host that cannot page unless the search could have listed a link', async () => {
  serveBigFolder({ paged: false })
  expect((await readDeleteUndoSnapshot(CONTEXT, PLAIN))?.content).toBe('notes\n')

  useAppStore.setState({
    settings: { ...getDefaultSettings('/home'), followSymlinkedDirectories: true }
  })
  expect(await readDeleteUndoSnapshot(CONTEXT, LINK)).toBeNull()
})
