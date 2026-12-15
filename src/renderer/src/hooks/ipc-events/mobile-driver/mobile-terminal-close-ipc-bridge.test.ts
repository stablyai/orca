// @vitest-environment happy-dom
// A file another device opens in a workspace of this window (navigation not the host's) only joins
// its tabs: the tab this window's person selected there stays selected, whether or not it is shown.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { registerMobileAndTerminalCloseIpcBridge } from './mobile-terminal-close-ipc-bridge'

type Listener = (payload: unknown) => void
const listeners = new Map<string, Listener>()
let unsubs: (() => void)[] = []

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  // Each `on…` channel keeps its listener; the rest of the bridge's calls answer nothing.
  const ui = new Proxy(
    {},
    {
      get: (_target, name: string) =>
        name.startsWith('on')
          ? (listener: Listener) => {
              listeners.set(name, listener)
              return () => listeners.delete(name)
            }
          : () => undefined
    }
  )
  vi.stubGlobal('api', { ...window.api, ui })
  registerMobileAndTerminalCloseIpcBridge(unsubs, () => undefined)
})

afterEach(() => {
  for (const unsub of unsubs) {
    unsub()
  }
  unsubs = []
  listeners.clear()
  vi.unstubAllGlobals()
})

function openOwn(worktreeId: string, relativePath: string): string {
  const fileId = useAppStore.getState().openFile(
    {
      filePath: `/repo/${relativePath}`,
      relativePath,
      worktreeId,
      language: 'typescript',
      mode: 'edit'
    },
    { selection: 'background' }
  )
  if (typeof fileId !== 'string') {
    throw new Error('Expected synchronous open')
  }
  return fileId
}

it.each([
  ['shown', 'wt-1'],
  ['not shown', 'wt-2']
])(
  'keeps the selected tab of a workspace %s when another device opens a file or diff there',
  (_, shown) => {
    const own = openOwn('wt-1', 'mine.ts')
    useAppStore.setState({ activeWorktreeId: shown })
    for (const navigation of ['caller', 'clients'] as const) {
      listeners.get('onOpenFileFromMobile')!({
        worktreeId: 'wt-1',
        filePath: `/repo/${navigation}.ts`,
        relativePath: `${navigation}.ts`,
        navigation
      })
      listeners.get('onOpenDiffFromMobile')!({
        worktreeId: 'wt-1',
        filePath: `/repo/${navigation}-diff.ts`,
        relativePath: `${navigation}-diff.ts`,
        staged: false,
        navigation
      })
    }
    const state = useAppStore.getState()
    expect(state.openFiles.filter((file) => file.worktreeId === 'wt-1')).toHaveLength(5)
    expect(state.activeFileIdByWorktree['wt-1']).toBe(own)
  }
)
