import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '../../tabs/tabs-drawn-from-main.test-fixture'
import { makeWorktree } from '../../worktrees/worktree.test-fixture'
import type { OpenFile } from '../types/open-file'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply({
    ...(await importOriginal<typeof RuntimeRpcCallModule>()),
    callRuntimeRpc: vi.fn().mockResolvedValue({ ok: true })
  })
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

const worktreeId = 'local-files'
const composed = '/repo/Caf\u00e9.md'
const decomposed = '/repo/Cafe\u0301.md'
const identity = { size: 8, isDirectory: false, mtime: 0, fileIdentity: '1:2' }
const stat = vi.fn((_args: { filePath: string }) => Promise.resolve(identity))

let store: ReturnType<typeof createTestStore>
let drawn: TabsDrawnFromMain | null = null

function file(filePath: string): OpenFile {
  return {
    id: filePath,
    isDirty: false,
    filePath,
    relativePath: filePath.slice('/repo/'.length),
    worktreeId,
    language: 'markdown',
    mode: 'edit'
  }
}

function open(filePath: string, preview = false) {
  return store.getState().openFile(file(filePath), { preview })
}

beforeEach(async () => {
  stat.mockReset()
  vi.stubGlobal('navigator', { userAgent: 'Macintosh' })
  vi.stubGlobal('window', { api: { fs: { stat } } })
  store = createTestStore()
  seedStore(store, {
    activeWorktreeId: worktreeId,
    worktreesByRepo: {
      'repo-1': [makeWorktree({ id: worktreeId, repoId: 'repo-1', path: '/repo', hostId: 'local' })]
    }
  })
  drawn = await drawTabsFromMain(store)
})

afterEach(() => {
  drawn?.close()
  drawn = null
  vi.unstubAllGlobals()
})

// #56816: only matching spellings reach the host, and a superseded preview must stop probing.
describe('editor file identity probe budget', () => {
  it.each([100, 1000])('skips probes for %d unrelated tabs and exact reopens', async (count) => {
    store.setState({
      openFiles: [
        ...Array.from({ length: count }, (_, index) => file(`/repo/open-${index}.md`)),
        file(decomposed)
      ]
    })

    await open('/repo/other.md')
    await open(decomposed)
    expect(stat).toHaveBeenCalledTimes(0)
    expect(await open(composed)).toBe(decomposed)
    expect(stat.mock.calls.map(([args]) => args.filePath)).toEqual([composed, decomposed])
  })

  it('skips the candidate probe when the only interested preview was superseded', async () => {
    await open(decomposed)
    const pending = Promise.withResolvers<typeof identity>()
    stat.mockReturnValueOnce(pending.promise)
    const preview = open(composed, true)
    await open('/repo/other.md')

    pending.resolve(identity)
    expect(await preview).toBeUndefined()
    expect(stat.mock.calls.map(([args]) => args.filePath)).toEqual([composed])
  })

  it('allows a permanent open sharing the same probe to finish after preview supersession', async () => {
    await open(decomposed)
    const pending = Promise.withResolvers<typeof identity>()
    stat.mockReturnValueOnce(pending.promise)
    const preview = open(composed, true)
    const permanent = open(composed)

    pending.resolve(identity)
    expect(await preview).toBeUndefined()
    expect(await permanent).toBe(decomposed)
    expect(stat.mock.calls.map(([args]) => args.filePath)).toEqual([composed, decomposed])
  })
})
