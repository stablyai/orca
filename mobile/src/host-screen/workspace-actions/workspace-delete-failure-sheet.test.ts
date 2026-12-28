// Data loss: Delete on a failed delete's sheet overrides that workspace's archive script, so it must act on
// the workspace the sheet names, once, and never on the next one. The real screen part and sheets run.
import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mountFixture } from '../../test-support/rpc-recording/react-mounting/recorder-fixture-shape'
import {
  RpcClientContext,
  type RpcClientContextValue
} from '../../transport/connection/rpc-client-context-contract'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { HostScreenOverlays } from '../host-screen-overlays'
import type { HostScreenController } from '../use-host-screen-controller'
import { useWorktreeDeleteFailure } from './use-worktree-delete-failure'

type Phone = { ends: ((finished: boolean) => void)[]; spoken: string[] }

const phone = vi.hoisted<Phone>(() => ({ ends: [], spoken: [] }))

vi.mock('react-native', () => ({
  Keyboard: { dismiss: () => {} },
  Modal: 'Modal',
  Platform: { OS: 'ios', select: (choices: { ios?: unknown }) => choices.ios },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles, absoluteFill: {}, hairlineWidth: 1 },
  Text: 'Text',
  useWindowDimensions: () => ({ width: 400, height: 800 }),
  View: 'View'
}))
// Values land at once; what an animation runs at its end waits in `ends`.
vi.mock('react-native-reanimated', async () => {
  const { useRef } = await import('react')
  const animate = (to: number, _config: unknown, onEnd?: (finished: boolean) => void) => {
    if (onEnd) {
      phone.ends.push(onEnd)
    }
    return to
  }
  return {
    default: { View: 'View', ScrollView: 'ScrollView' },
    Easing: { bezier: () => (value: number) => value },
    ReduceMotion: { Never: 'never' },
    cancelAnimation: () => {},
    runOnJS: (run: unknown) => run,
    useAnimatedScrollHandler: () => () => {},
    useAnimatedStyle: (style: () => unknown) => style(),
    useSharedValue: (value: unknown) => useRef({ value }).current,
    withSpring: animate,
    withTiming: animate
  }
})
vi.mock('react-native-gesture-handler', () => {
  const pan = () => {
    const gesture: Record<string, () => unknown> = {}
    for (const step of [
      'activeOffsetY',
      'simultaneousWithExternalGesture',
      'onBegin',
      'onUpdate',
      'onEnd'
    ]) {
      gesture[step] = () => gesture
    }
    return gesture
  }
  return {
    Gesture: { Native: () => ({}), Pan: pan },
    GestureDetector: 'GestureDetector',
    GestureHandlerRootView: 'GestureHandlerRootView'
  }
})
vi.mock('lucide-react-native', () => ({ Check: 'Check' }))
vi.mock('../../components/motion/AutoHeight', () => ({ AutoHeight: 'AutoHeight' }))
vi.mock('../../layout/responsive-layout', () => ({
  useResponsiveLayout: () => ({ isWideLayout: false, modalMaxWidth: 0 })
}))
vi.mock('../../layout/side-safe-area', () => ({
  useWindowSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 })
}))
vi.mock('../../navigation/use-back-claim', () => ({ useBackClaim: () => {} }))
vi.mock('../../platform/accessibility/accessibility-announcer', () => {
  const announce = (message: string) => {
    phone.spoken.push(message)
    return new Promise<boolean>(() => {})
  }
  return { useAccessibilityAnnouncer: () => announce }
})
vi.mock('../../platform/accessibility/use-reduced-motion', () => ({ useReduceMotion: () => false }))
vi.mock('../../platform/keyboard/keyboard-occlusion', () => ({
  currentSoftKeyboardHeight: () => 0,
  subscribeSoftKeyboard: () => () => {}
}))
// The rest of the screen part has no share in these sheets.
vi.mock('../../platform/external-links/external-link', () => ({ openExternalLink: () => {} }))
vi.mock('../../navigation/workspace-execution-host', () => ({ workspaceRouteHref: () => '' }))
vi.mock('../../worktree/execution-hosts/workspace-server', () => ({
  useWorkspaceServer: () => ({})
}))
vi.mock('../../components/sheets/ActionSheetModal', () => ({ ActionSheetContent: 'RowMenu' }))
vi.mock('../../components/controls/MobilePendingButton', () => ({ MobilePendingButton: 'Button' }))
vi.mock('../../components/icons/MobileRepoIcon', () => ({ MobileRepoIcon: 'MobileRepoIcon' }))
vi.mock('../../new-workspace/creation/modal/NewWorktreeModalController', () => ({
  NewWorktreeModalController: () => null
}))
vi.mock('../../host-new-worktree-session-route', () => ({
  hostNewWorktreeSessionRoute: () => ''
}))
vi.mock('../../host-update-notice/HostUpdateNotice', () => ({ HostUpdateToast: () => null }))
vi.mock('../catalog/host-repo-looks', () => ({ useRepoLookById: () => new Map() }))
vi.mock('../host-new-bot-sheet', () => ({ HostNewBotSheet: () => null }))
vi.mock('../workspace-options/workspace-options-sheet', () => ({
  WorkspaceOptionsSheet: () => null
}))
vi.mock('./use-workspace-hand-to-bot', () => ({
  useWorkspaceHandToBot: () => ({ busy: false, target: null, newBotSheet: null, reset: () => {} })
}))
vi.mock('./use-workspace-row-menu-actions', () => ({ useWorkspaceRowMenuActions: () => [] }))
vi.mock('./workspace-delete-confirm-sheet', () => ({ WorkspaceDeleteConfirmSheet: () => null }))
vi.mock('./workspace-details-sheet', () => ({ WorkspaceDetailsSheet: () => null }))
vi.mock('./workspace-rename-sheet', () => ({ WorkspaceRenameSheet: () => null }))
vi.mock('./workspace-status-sheet', () => ({ WorkspaceStatusSheet: () => null }))

const PAUSE_MS = 600
const client = mountFixture<RpcClient>({})
const otherClient = mountFixture<RpcClient>({})
const row = (displayName: string, path: string) =>
  mountFixture<Worktree>({
    worktreeId: `repo-1::${path}`,
    repoId: 'repo-1',
    repo: 'acme',
    displayName,
    branch: 'main',
    path
  })
const EXITED = { message: 'Archive hook failed', data: { outcome: 'exited', output: 'exit 1' } }

let time = 1_700_000_000_000
let menuRow: Worktree | null
let asksAboutScript: boolean
let current: RpcClient
let hidden: boolean
let openClients: RpcClient[]
let deletedPaths: string[]
let failures: ReturnType<typeof useWorktreeDeleteFailure>
let screen: ReactTestRenderer

const connections = mountFixture<RpcClientContextValue>({
  getAllClients: () => openClients.map((open) => ({ hostId: 'host', client: open }))
})

const Screen = () => {
  failures = useWorktreeDeleteFailure(current)
  const controller = mountFixture<HostScreenController>({
    actions: {
      ...failures,
      archiveTrustRequest: asksAboutScript
        ? {
            item: row('asked', '/w/asked'),
            prompt: {
              kind: 'archive',
              repoId: 'repo-1',
              repoName: 'acme',
              scriptContent: 'make clean',
              contentHash: 'hash-1',
              previouslyApproved: false,
              versionOnly: false
            }
          }
        : null,
      deleteDespiteArchiveHookFailure: ({ item }) => deletedPaths.push(item.path)
    },
    hidden,
    sectionsResult: { repoById: new Map() },
    state: { actionTarget: menuRow, confirmDelete: null, hostLabelById: new Map() }
  })
  // As Home does after a press in a list of one computer: the menu names none, a failure does.
  return createElement(HostScreenOverlays, {
    controller,
    bottomBarHeight: 0,
    failureComputer: 'Studio'
  })
}
const drawScreen = () =>
  createElement(RpcClientContext.Provider, { value: connections }, createElement(Screen))
const redraw = (change: () => void) =>
  act(() => {
    change()
    screen.update(drawScreen())
  })

const scriptFails = (item: Worktree) =>
  act(() =>
    failures.reportScriptFailure({ rowClient: client, desktopClient: client }, item, EXITED)
  )
const showMenu = (item: Worktree | null) =>
  redraw(() => {
    menuRow = item
  })
const showQuestion = (asks: boolean) =>
  redraw(() => {
    asksAboutScript = asks
  })
const showComputer = (next: RpcClient) =>
  redraw(() => {
    current = next
  })
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms))
const texts = (): unknown[] =>
  screen.root.findAll(({ type }) => String(type) === 'Text').map(({ props }) => props.children)
const titles = () => texts().filter((text) => String(text).startsWith('Failed to delete'))
const questions = () => texts().filter((text) => text === 'Run once')
const menus = () => screen.root.findAll(({ type }) => String(type) === 'RowMenu')
// Closing by the backdrop first slides away, then hides.
const finishAnimations = () => {
  for (let step = 0; step < 2; step++) {
    act(() => phone.ends.splice(0).forEach((onEnd) => onEnd(true)))
  }
}
function pressOf(label: string): () => void {
  let node: ReactTestInstance | null = screen.root.find(
    ({ props }) => props.accessibilityLabel === label || props.children === label
  )
  while (node && String(node.type) !== 'Pressable') {
    node = node.parent
  }
  return node?.props.onPress
}

beforeEach(() => {
  // Later than any pause the test before left behind.
  time += 60_000
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: time })
  phone.ends = []
  phone.spoken = []
  menuRow = null
  asksAboutScript = false
  current = client
  hidden = false
  openClients = [client]
  deletedPaths = []
  act(() => {
    screen = create(drawScreen())
  })
})

afterEach(() => {
  act(() => screen.unmount())
  vi.useRealTimers()
})

it('deletes only the workspace on screen, once', () => {
  scriptFails(row('one', '/w/one'))
  const pressDelete = pressOf('Delete')
  act(() => {
    pressDelete()
    pressDelete()
  })
  expect(deletedPaths).toEqual(['/w/one'])
  finishAnimations()
  wait(PAUSE_MS)
  expect(titles()).toEqual([])
})

it('opens the next message after the pause, and keeps the words of the one that closes', () => {
  scriptFails(row('one', '/w/one'))
  scriptFails(row('two', '/w/two'))
  scriptFails(row('three', '/w/three'))
  act(() => pressOf('OK')())
  // A second tap can't read or reach the next one.
  expect(titles()).toEqual(['Failed to delete "one"'])
  finishAnimations()
  wait(PAUSE_MS - 1)
  expect(titles()).toEqual([])
  wait(1)
  expect(titles()).toEqual(['Failed to delete "two"'])

  act(() => pressOf('Dismiss drawer')())
  finishAnimations()
  wait(PAUSE_MS)
  expect(titles()).toEqual(['Failed to delete "three"'])
  expect(deletedPaths).toEqual([])
})

// Data loss: a workspace may be replaced at its path while its message is up, and a later failure took this
// Delete away before failures waited in line.
it('takes Delete from an open message once another failure is in line, and leaves the rest of it', () => {
  scriptFails(row('one', '/w/one'))
  act(() => pressOf('Show details')())
  const before = texts().filter((text) => text !== 'Cancel' && text !== 'Delete')
  expect(before).toContain('exit 1')
  scriptFails(row('two', '/w/two'))
  expect(texts()).toEqual([...before, 'OK'])
  act(() => pressOf('OK')())
  finishAnimations()
  expect(deletedPaths).toEqual([])
  wait(PAUSE_MS)
  expect(titles()).toEqual(['Failed to delete "two"'])
  expect(texts()).not.toContain('Delete')
})

it('sends nothing for a press on Delete that lands after another failure but before the redraw', () => {
  scriptFails(row('one', '/w/one'))
  const pressDelete = pressOf('Delete')
  act(() => {
    failures.reportDeleteFailure(client, row('two', '/w/two'), { message: 'Git is busy' })
    pressDelete()
  })
  expect(deletedPaths).toEqual([])
  finishAnimations()
  wait(PAUSE_MS)
  expect(titles()).toEqual(['Failed to delete "two"'])
})

it('keeps Delete when another computer has a failure, or this one only an update notice', () => {
  openClients = [client, otherClient]
  scriptFails(row('one', '/w/one'))
  act(() => {
    failures.reportDeleteFailure(otherClient, row('two', '/w/two'), { message: 'Git is busy' })
    failures.reportDeleteFailure(client, row('three', '/w/three'), {
      code: 'method_not_found',
      message: ''
    })
  })
  act(() => pressOf('Delete')())
  expect(deletedPaths).toEqual(['/w/one'])
})

it('shows and speaks the path wherever Delete overrides a script', () => {
  scriptFails(row('api', '/home/sam/work/api'))
  expect(texts()).toContain('Studio · /home/sam/work/api')
  expect(phone.spoken).toEqual([
    'Failed to delete "api". Studio · /home/sam/work/api. Its archive script failed.'
  ])
})

// Data loss: after a wait the path may hold a new workspace, which Delete would remove without its script.
it.each([
  [999, true],
  [1000, false],
  [1001, false]
])('after a wait of %i ms, offers Delete: %s', (waited, offersDelete) => {
  showMenu(row('one', '/w/one'))
  scriptFails(row('two', '/w/two'))
  wait(waited - PAUSE_MS)
  showMenu(null)
  finishAnimations()
  wait(PAUSE_MS)
  expect(titles()).toEqual(['Failed to delete "two"'])
  expect(texts()).toEqual(
    expect.arrayContaining(['Studio · /w/two', 'Its archive script failed.', 'Show details'])
  )
  expect(texts().includes('Delete')).toBe(offersDelete)
  act(() => pressOf(offersDelete ? 'Delete' : 'OK')())
  finishAnimations()
  expect(titles()).toEqual([])
  expect(deletedPaths).toEqual(offersDelete ? ['/w/two'] : [])
})

it('takes Delete from a message that comes back after its screen was hidden', () => {
  scriptFails(row('one', '/w/one'))
  expect(texts()).toContain('Delete')
  redraw(() => {
    hidden = true
  })
  finishAnimations()
  expect(titles()).toEqual([])
  wait(1000)
  redraw(() => {
    hidden = false
  })
  wait(PAUSE_MS)
  expect(titles()).toEqual(['Failed to delete "one"'])
  expect(texts()).not.toContain('Delete')
})

// Race: a refusal can arrive after its connection was replaced, and that client never shows again.
it('drops the failures of a replaced connection, late ones too, and keeps those of a live one', () => {
  openClients = [client, otherClient]
  scriptFails(row('one', '/w/one'))
  showComputer(otherClient)
  expect(failures.deleteFailure).toBeNull()
  showComputer(client)
  expect(failures.deleteFailure?.item.displayName).toBe('one')

  openClients = [otherClient]
  showComputer(otherClient)
  showComputer(client)
  expect(failures.deleteFailure).toBeNull()

  showComputer(otherClient)
  scriptFails(row('late', '/w/late'))
  showComputer(client)
  expect(failures.deleteFailure).toBeNull()
})

it('speaks no empty part when the computer gives no reason', () => {
  act(() => failures.reportDeleteFailure(client, row('one', '/w/one'), { message: '' }))
  expect(phone.spoken).toEqual(['Failed to delete "one". Studio · acme · main'])
})

// Data loss: neither message was read before another workspace could take its path.
it('offers no Delete on either of two failures that came behind a menu, however short the wait', () => {
  showMenu(row('menu', '/w/menu'))
  scriptFails(row('one', '/w/one'))
  wait(50)
  scriptFails(row('two', '/w/two'))
  wait(100)
  showMenu(null)
  finishAnimations()
  wait(PAUSE_MS)
  expect(titles()).toEqual(['Failed to delete "one"'])
  expect(texts()).not.toContain('Delete')
  act(() => pressOf('OK')())
  finishAnimations()
  wait(PAUSE_MS)
  expect(titles()).toEqual(['Failed to delete "two"'])
  expect(texts()).not.toContain('Delete')
  act(() => pressOf('OK')())
  finishAnimations()
  expect(titles()).toEqual([])
  expect(deletedPaths).toEqual([])
})

// Data loss: a script question that waits unseen would be answered for a workspace that may have changed.
it('opens a script question over a menu at once, and holds a failure until it is answered', () => {
  showMenu(row('one', '/w/one'))
  showQuestion(true)
  expect(menus()).toHaveLength(1)
  expect(questions()).toHaveLength(1)
  scriptFails(row('two', '/w/two'))
  showMenu(null)
  finishAnimations()
  wait(PAUSE_MS)
  expect(titles()).toEqual([])
  showQuestion(false)
  finishAnimations()
  wait(PAUSE_MS - 1)
  expect(titles()).toEqual([])
  wait(1)
  expect(titles()).toEqual(['Failed to delete "two"'])
})

it('opens a script question at once with a message up, and only then the next message', () => {
  scriptFails(row('one', '/w/one'))
  scriptFails(row('two', '/w/two'))
  showQuestion(true)
  expect(questions()).toHaveLength(1)
  expect(titles()).toEqual(['Failed to delete "one"'])
  act(() => pressOf('OK')())
  finishAnimations()
  wait(PAUSE_MS)
  expect(questions()).toHaveLength(1)
  expect(titles()).toEqual([])
  showQuestion(false)
  finishAnimations()
  wait(PAUSE_MS)
  expect(titles()).toEqual(['Failed to delete "two"'])
})

it('closes the update notices of one server together, and keeps those of another', () => {
  const tooOld = { code: 'method_not_found', message: '' }
  const onServer: Worktree = { ...row('three', '/w/three'), hostId: 'runtime:server' }
  const closeNotice = () =>
    act(() => {
      if (failures.hostUpdateFailure) {
        failures.dismissDeleteFailure(failures.hostUpdateFailure)
      }
    })
  act(() => {
    failures.reportDeleteFailure(client, row('one', '/w/one'), tooOld)
    failures.reportDeleteFailure(client, onServer, tooOld)
    failures.reportDeleteFailure(client, row('two', '/w/two'), tooOld)
  })
  expect(failures.hostUpdateFailure?.item.displayName).toBe('one')
  closeNotice()
  expect(failures.hostUpdateFailure?.item.displayName).toBe('three')
  closeNotice()
  expect(failures.hostUpdateFailure).toBeNull()
})

// Data loss: a failure that rose over the confirm would trade places with its Delete under a finger.
it('never opens a failure over a menu, even one opened as it arrives or in its pause', () => {
  redraw(() => {
    menuRow = row('one', '/w/one')
    failures.reportDeleteFailure(client, row('two', '/w/two'), { message: 'Git is busy' })
  })
  expect(menus()).toHaveLength(1)
  expect(titles()).toEqual([])
  showMenu(null)
  finishAnimations()
  wait(PAUSE_MS / 2)
  showMenu(row('one', '/w/one'))
  wait(PAUSE_MS)
  expect(menus()).toHaveLength(1)
  expect(titles()).toEqual([])
  showMenu(null)
  finishAnimations()
  wait(PAUSE_MS)
  expect(titles()).toEqual(['Failed to delete "two"'])
})
