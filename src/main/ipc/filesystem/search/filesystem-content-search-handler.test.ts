import { ChildProcess } from 'node:child_process'
import { expect, it, vi } from 'vitest'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import { registerFilesystemContentSearchHandler } from './filesystem-content-search-handler'

const { run, stop } = vi.hoisted(() => ({
  run: vi.fn<(args: { onSpawn: (child: unknown) => () => void }) => Promise<unknown>>(),
  stop: vi.fn()
}))
vi.mock('electron', () => ({ ipcMain: {} }))
vi.mock('../../../ripgrep/bundled-ripgrep-text-search', () => ({
  runBundledRipgrepTextSearch: run
}))
vi.mock('../../../ripgrep/bundled-ripgrep-stop', () => ({ stopBundledRipgrep: stop }))
vi.mock('../../../ripgrep/bundled-ripgrep-wsl-distro-gate', () => ({
  assertBundledRipgrepRootDistroRunning: async () => undefined
}))
vi.mock('../../../filesystem/access/local-file-access-resolution', () => ({
  resolveDesktopAuthorizedPath: async (path: string) => path
}))
vi.mock('../../worktrees/local-worktree-runtime-options', () => ({
  getLocalGitOptionsForRegisteredWorktree: () => ({})
}))

it.each([
  ['first', [0, 1]],
  ['last', [1, 0]]
])('stops only the older of two searches when its folder check ends %s', async (_name, order) => {
  stop.mockClear()
  const handlers = new Map<string, (...args: never[]) => unknown>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these two fields, and every store reader is mocked.
  const context = {
    store: {},
    activeTextSearches: new Map()
  } as unknown as FilesystemHandlerContext
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registration only calls handle.
  const ipc = {
    handle: (channel: string, handler: (...args: never[]) => unknown) =>
      handlers.set(channel, handler)
  } as unknown as IpcHandleRegistrar
  registerFilesystemContentSearchHandler(context, ipc)
  const spawns: (() => void)[] = []
  const children = [new ChildProcess(), new ChildProcess()]
  run.mockImplementation(
    ({ onSpawn }) =>
      new Promise(() => {
        const child = children[spawns.length]
        spawns.push(() => onSpawn(child))
      })
  )
  const event = { sender: { id: 1, once: () => undefined } }
  const search = handlers.get('fs:search')
  for (const query of ['first', 'second']) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the captured handler takes the event and the search arguments.
    void search?.(...([event, { query, rootPath: '/repo' }] as never[]))
  }
  await vi.waitFor(() => expect(spawns).toHaveLength(2))

  order.forEach((index) => spawns[index]?.())

  // Compared by identity: two fresh ChildProcess objects are deep-equal.
  expect(stop.mock.calls.map(([child]) => children.indexOf(child))).toEqual([0])
})
