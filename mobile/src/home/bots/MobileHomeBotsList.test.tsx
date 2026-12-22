// The Bots tab and the computer's page lead with pinned bots and rooms, and say they are pinned.
import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { BotGroup } from '../../../../src/shared/bots/bot-group-schema'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { MobileBotGroupRow } from '../../bots/MobileBotGroupRow'
import { MobileBotHomeRow } from '../../bots/MobileBotHomeRow'
import { phoneBotSchema } from '../../bots/host-bots-operations'
import type { Worktree, WorktreeRowView } from '../../worktree/workspace-list/workspace-list-types'
import type { HomeRowBase } from './home-bot-row-views'
import type { HomeBotRow } from './home-bot-rows'
import { MobileHomeBotsList } from './MobileHomeBotsList'

vi.mock('react-native', async () => {
  const { createElement: element } = await import('react')
  return {
    View: 'View',
    Text: 'Text',
    // A shared row draws through its Pressable's render function.
    Pressable: ({
      children,
      ...props
    }: {
      children?: ReactNode | ((state: { pressed: boolean }) => ReactNode)
    }) =>
      element(
        'Row',
        props,
        typeof children === 'function' ? children({ pressed: false }) : children
      ),
    Platform: { OS: 'ios', select: (options: Record<string, unknown>) => options.ios },
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    useColorScheme: () => 'dark',
    AppState: { addEventListener: () => ({ remove() {} }) },
    Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove() {} }) }
  }
})
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback,
  useMobileUiLocale: () => 'en'
}))
vi.mock('../../platform/accessibility/use-reduced-motion', () => ({ useReduceMotion: () => true }))
vi.mock('../../platform/haptics/haptics', () => ({ triggerMediumImpact: () => {} }))
vi.mock('../../components/motion/css-transition', () => ({
  MotionView: 'View',
  cssTransition: () => ({})
}))
vi.mock('../../components/motion/AutoHeight', () => ({
  Presence: ({ children }: { children: ReactNode }) => children
}))
vi.mock('../../bots/use-mobile-bot-usage-limit-stop', () => ({
  useMobileBotUsageLimitStop: () => null
}))
// Pictures, headings and the folder row draw native art; only the rows' order and words matter here.
vi.mock('../../bots/BotFace', () => ({ BOT_LANE: 40, BotFace: () => null }))
vi.mock('../../bots/MobileBotFaceStack', () => ({ MobileBotFaceStack: () => null }))
vi.mock('../../bots/MobileBotAvatar', () => ({ MobileBotAvatar: () => null }))
vi.mock('./MobileHomeBotFace', () => ({
  botFaceState: () => 'idle',
  MobileHomeBotFace: () => null
}))
vi.mock('./MobileHomeBotFolderRow', () => ({
  MobileHomeBotFolderRow: (props: { name: string }) =>
    createElement('Row', { accessibilityLabel: `folder ${props.name}` })
}))
vi.mock('../MobileHomeSectionHeading', () => ({
  MobileHomeSectionHeading: (props: { title: string }) =>
    createElement('Row', { accessibilityLabel: `heading ${props.title}` })
}))

let tree: ReactTestRenderer | null = null

afterEach(() => {
  const shown = tree
  if (shown) {
    act(() => shown.unmount())
  }
  tree = null
})

/** Each row, folder and heading in drawn order: its spoken name, and whether it draws the pin. */
function drawn(element: ReturnType<typeof createElement>): [string, boolean][] {
  act(() => {
    tree?.unmount()
    tree = create(element)
  })
  return shown()
}

const isHost = (node: { type: unknown }, name: string): boolean => node.type === name

function shown(): [string, boolean][] {
  return tree!.root
    .findAll((node) => isHost(node, 'Row'))
    .map((node) => [
      String(node.props.accessibilityLabel).split(', line')[0],
      node.findAll((child) => isHost(child, 'Pin')).length > 0
    ])
}

const base = (name: string, activityAt: number): HomeRowBase => ({
  key: name,
  placeKey: 'studio',
  computerKey: 'studio',
  pairedHostId: 'studio',
  executionHost: LOCAL_EXECUTION_HOST_ID,
  hostLabel: 'Studio',
  title: name,
  preview: 'line',
  age: null,
  unread: false,
  needsYou: 0,
  activityAt
})

function bot(name: string, activityAt: number, pinned = false): HomeBotRow {
  return {
    ...base(name, activityAt),
    kind: 'bot',
    bot: phoneBotSchema.parse({
      id: name,
      name,
      folder: name,
      folderWorkspaceId: name,
      agent: 'claude',
      paused: false,
      avatar: null,
      notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
      members: [],
      slack: null,
      linear: null,
      github: null,
      google: false,
      ...(pinned ? { pinnedAt: 5 } : {})
    }),
    dot: null,
    line: null,
    asking: false
  }
}

function group(name: string, pinned: boolean): BotGroup {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rows read only these.
  return {
    id: name,
    name,
    memberBotIds: [],
    ...(pinned ? { pinnedAt: 5 } : {})
  } as unknown as BotGroup
}

/** Home's rows, newest first: the pinned bot and room are its oldest, older than the folder. */
function homeList(state: { pinned: boolean; asking?: boolean; only?: readonly string[] }) {
  const all: HomeBotRow[] = [
    bot('recent', 80),
    bot('filed', 70),
    bot('chief', 20, state.pinned),
    { ...base('room', 10), kind: 'group', group: group('room', state.pinned), faces: [], dot: null }
  ]
  const rows = all.filter((row) => state.only?.includes(row.title) ?? true)
  const asks = new Map(
    state.asking ? [['chief', { text: 'line', more: 0, age: '1m', onPress: () => {} }]] : []
  )
  return createElement(MobileHomeBotsList, {
    rows,
    listedRows: rows,
    // The pinned bot is filed too.
    folders: [
      { id: 'work', name: 'Work', folded: false, keys: ['filed', 'chief'], hostLabel: 'Studio' }
    ],
    query: '',
    narrowed: false,
    asks,
    askCount: asks.size,
    askingBotIds: new Set(asks.keys()),
    underInvites: false,
    onOpen: () => {}
  })
}

it('leads with the pinned bot and room, above the more recent folder, and files them back', () => {
  expect(drawn(homeList({ pinned: true }))).toEqual([
    ['chief, Pinned', true],
    ['room, Pinned', true],
    ['recent', false],
    ['folder Work', false],
    ['filed', false]
  ])
  expect(drawn(homeList({ pinned: false }))).toEqual([
    ['recent', false],
    ['folder Work', false],
    ['filed', false],
    ['chief', false],
    ['room', false]
  ])
})

it('lists a pinned bot that asks once, in Needs you, and among the pinned once answered', () => {
  expect(drawn(homeList({ pinned: true, asking: true }))).toEqual([
    ['heading Needs you', false],
    ['chief, Pinned', true],
    ['heading All bots', false],
    ['room, Pinned', true],
    ['recent', false],
    ['folder Work', false],
    ['filed', false]
  ])
  act(() => tree!.update(homeList({ pinned: true })))
  expect(shown()).toEqual([
    ['chief, Pinned', true],
    ['room, Pinned', true],
    ['recent', false],
    ['folder Work', false],
    ['filed', false]
  ])
  // With nothing but pinned rows left, they still don't read as more of Needs you.
  expect(drawn(homeList({ pinned: true, asking: true, only: ['chief', 'room'] }))).toEqual([
    ['heading Needs you', false],
    ['chief, Pinned', true],
    ['heading All bots', false],
    ['room, Pinned', true]
  ])
})

// The computer's page draws its own two rows over the shared row view.
it('marks and names a pinned room and bot there, and only those', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rows read only these.
  const item = { displayName: 'room', unread: false, isActive: false } as unknown as Worktree
  const rowsAt = (pinned: boolean) => {
    const facts = {
      botId: 'chief',
      avatar: { kind: 'mascot', id: 'A1' },
      status: 'inactive',
      dot: 'inactive',
      workspaceIds: [],
      line: { chatSessionId: null, links: [], waits: [], itemsNeedingYou: 0 },
      statusLine: 'idle',
      paused: false,
      ...(pinned ? { pinned: true } : {})
    }
    return [
      createElement(MobileBotGroupRow, {
        item,
        facts: { group: group('room', pinned), members: [], dot: null },
        isReadOnly: false,
        onPress: () => {}
      }),
      createElement(MobileBotHomeRow, {
        item: { ...item, displayName: 'chief' },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
        view: { botFacts: facts } as unknown as WorktreeRowView,
        isReadOnly: false,
        pairedHostId: null,
        onPress: () => {}
      })
    ]
  }
  for (const pinned of [true, false]) {
    const spoken = drawn(createElement('View', null, ...rowsAt(pinned))).map(([label, mark]) => [
      label.split(', ')[0],
      label.split(', ')[1] === 'Pinned',
      mark
    ])
    expect(spoken).toEqual([
      ['room', pinned, pinned],
      ['chief', pinned, pinned]
    ])
  }
})
