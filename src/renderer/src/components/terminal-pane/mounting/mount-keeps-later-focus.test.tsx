// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { UseTerminalPaneLifecycleDeps } from './terminal-pane-lifecycle-types'

// happy-dom has no canvas, so xterm cannot open; give each pane the focusable input xterm would.
vi.mock('@/lib/pane-manager/pane-lifecycle', async (importOriginal) => {
  const actual: object = await importOriginal()
  return {
    ...actual,
    openTerminal: (pane: { container: HTMLElement; terminal: { focus: () => void } }) => {
      const input = pane.container.appendChild(document.createElement('textarea'))
      pane.terminal.focus = () => input.focus()
    }
  }
})
vi.mock('../pty-connection/connect-pane-pty', () => ({
  connectPanePty: () => ({ dispose: () => {} })
}))
vi.mock('@/runtime/hosted-terminals/hydration/host-terminal-scrollback-hydration', () => ({
  startHostTerminalScrollbackHydration: () => null
}))

const { useAppStore } = await import('@/store/index')
const { useTerminalPaneMountLifecycle } = await import('./use-terminal-pane-mount-lifecycle')
const { useTerminalPaneLifecycleRefs } = await import('./use-terminal-pane-lifecycle-refs')

const TAB = 'left-tab'
const WORKTREE = 'repo-1::/workspace'
const LEAF = '11111111-1111-4111-8111-111111111111'
const ref = <T,>(current: T): { current: T } => ({ current })
const noop = (): void => {}
let frames: FrameRequestCallback[] = []

beforeEach(() => {
  frames = []
  Object.assign(window, {
    api: { platform: { get: () => ({ platform: 'darwin', osRelease: '' }) }, ui: {}, pty: {} }
  })
  useAppStore.setState({
    tabsByWorktree: {
      [WORKTREE]: [
        {
          id: TAB,
          ptyId: null,
          worktreeId: WORKTREE,
          title: 'left',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    }
  })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    frames[id - 1] = noop
  })
})

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

function MountedTab(): React.JSX.Element {
  const refs = useTerminalPaneLifecycleRefs()
  const containerRef = ref<HTMLDivElement | null>(null)
  const known: Partial<UseTerminalPaneLifecycleDeps> = {
    tabId: TAB,
    worktreeId: WORKTREE,
    cwd: '/workspace',
    isActive: true,
    isVisible: true,
    settings: null,
    settingsRef: ref(null),
    managerRef: ref(null),
    containerRef,
    expandedStyleSnapshotRef: ref(new Map()),
    paneTransportsRef: ref(new Map()),
    paneCwdRef: ref(new Map()),
    pathExistsCacheRef: ref(new Map()),
    paneMode2031Ref: ref(new Map()),
    paneKittyKeyboardModesRef: ref(new Map()),
    paneLastThemeModeRef: ref(new Map()),
    panePtyBindingsRef: ref(new Map()),
    replayingPanesRef: ref(new Map()),
    paneTitlesRef: ref({}),
    isActiveRef: ref(true),
    isVisibleRef: ref(true),
    effectiveMacOptionAsAltRef: ref('false'),
    initialLayoutRef: ref({
      root: { type: 'leaf', leafId: LEAF },
      activeLeafId: LEAF,
      expandedLeafId: null
    })
  }
  // Every other dependency is a callback this mount only passes along.
  const deps = new Proxy(known, {
    get: (target, key) => (Reflect.has(target, key) ? Reflect.get(target, key) : noop)
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the proxy answers every field the mount reads
  useTerminalPaneMountLifecycle(deps as UseTerminalPaneLifecycleDeps, refs)
  return <div ref={containerRef} />
}

it('a terminal that finishes mounting late leaves the split the user picked since selected', () => {
  render(<MountedTab />)
  expect(document.querySelector('[data-leaf-id] textarea')).not.toBeNull()
  const rightSplit = document.body.appendChild(document.createElement('textarea'))
  // Late focus leaves other text fields alone, but not another terminal's input.
  rightSplit.className = 'xterm-helper-textarea'
  rightSplit.focus()

  act(() => {
    for (let i = 0; i < frames.length; i += 1) {
      frames[i]?.(0)
    }
  })

  expect(frames.length).toBeGreaterThan(0)
  expect(document.activeElement).toBe(rightSplit)
})
