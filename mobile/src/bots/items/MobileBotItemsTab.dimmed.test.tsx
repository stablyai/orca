import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { BOT_ITEM_NO_FILTER } from '../../../../src/shared/bots/bot-item-groups'
import { makeTestBotItem } from '../../../../src/shared/bots/items/bot-item.test-fixture'
import { feedback } from '../../theme/mobile-theme'
import type { PhoneBot } from '../core/host-bots-operations'
import { MobileBotItemsTab } from './MobileBotItemsTab'
import type { PhoneBotItems } from './use-phone-bot-items'

vi.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  Pressable: 'Pressable',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  StyleSheet: { create: (x: unknown) => x, hairlineWidth: 1 },
  useColorScheme: () => 'light',
  AppState: { addEventListener: () => ({ remove() {} }) },
  Appearance: { getColorScheme: () => 'light', addChangeListener: () => ({ remove() {} }) }
}))
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../../components/feedback/MobileStateView', () => ({
  MobileNoMatchState: () => null,
  MobileStateView: () => null,
  MobileLoadErrorState: () => null,
  MobileOfflineState: () => null
}))
vi.mock('../../components/list/ListGroup', () => ({
  ListGroup: ({ children }: { children: unknown }) => children,
  ListRow: () => null,
  SectionHeader: () => null,
  LIST_LEADING_INSET: 0,
  LIST_ROW_PADDING: 12
}))
vi.mock('../settings/MobileBotSettingsOffline', () => ({ MobileBotSettingsOffline: () => null }))
vi.mock('./MobileBotItemsAllClear', () => ({ MobileBotItemsAllClear: () => null }))
vi.mock('./MobileBotItemRow', () => ({
  MobileBotItemRow: ({ disabled }: { disabled: boolean }) => createElement('Row', { disabled })
}))
vi.mock('./MobileBotNeedsYouGroup', () => ({ MobileBotNeedsYouGroup: () => null }))
vi.mock('./MobileBotWorkerApprovalAnswers', () => ({ HeldWorkerApprovalStreams: () => null }))
vi.mock('./phone-needs-you-asks', () => ({
  needsYouItemKey: (item: { uid: string }) => item.uid,
  openPhoneAsk: () => {}
}))
vi.mock('./needs-you-held-answers', () => ({
  useNeedsYouAnswersOwner: () => {},
  useNeedsYouUnanswered: (items: unknown) => items
}))

let tree: ReactTestRenderer | null = null

afterEach(() => {
  const shown = tree
  if (shown) {
    act(() => shown.unmount())
  }
  tree = null
})

const isHost = (node: { type: unknown }, name: string): boolean => node.type === name

const bot: PhoneBot = {
  id: 'bot-a',
  name: 'Example agent',
  hostId: 'local',
  folder: 'example',
  folderWorkspaceId: 'fixture',
  agent: 'codex',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null
}

function items(error: string | null): PhoneBotItems {
  return {
    read: {
      items: [makeTestBotItem(1, { status: 'working' })],
      counts: {},
      seenEventId: 'e1'
    },
    landed: true,
    noteSeen: () => {},
    items: [],
    error,
    retry: () => {},
    currentReads: 1,
    loadMoreClosed: null,
    closedEnded: true
  }
}

// Whether a disabled-opacity View holds the row, and whether the row is off.
function listShade(props: { online: boolean; error: string | null }) {
  act(() => {
    tree = create(
      createElement(MobileBotItemsTab, {
        bot,
        items: items(props.error),
        filter: BOT_ITEM_NO_FILTER,
        onClearFilter: () => {},
        staleDays: null,
        seenEventId: 'e1',
        now: 100,
        online: props.online,
        hostName: 'Example host',
        selected: new Set<string>(),
        onSelected: () => {},
        onOpen: () => {},
        setSheet: () => {},
        after: null,
        asks: [],
        askOpeners: { chat() {}, worker() {}, access() {} },
        client: null,
        showToast: () => {}
      })
    )
  })
  const row = tree!.root.find((node) => isHost(node, 'Row'))
  const dimmed = tree!.root
    .findAll(
      (node) => isHost(node, 'View') && node.props.style?.opacity === feedback.disabledOpacity
    )
    .some((view) => view.findAll((node) => node === row).length > 0)
  return { dimmed, rowDisabled: row.props.disabled }
}

it('dims a kept list while the host is offline, so its disabled rows do not look tappable', () => {
  expect(listShade({ online: false, error: null })).toEqual({ dimmed: true, rowDisabled: true })
})

it('dims a kept list after a failed re-read, and leaves a live list as is', () => {
  expect(listShade({ online: true, error: 'x' })).toEqual({ dimmed: true, rowDisabled: true })
  act(() => tree!.unmount())
  expect(listShade({ online: true, error: null })).toEqual({ dimmed: false, rowDisabled: false })
})
