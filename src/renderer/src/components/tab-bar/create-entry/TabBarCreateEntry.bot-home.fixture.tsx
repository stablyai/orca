import { DndContext } from '@dnd-kit/core'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { stubBots, type StubBotCalls } from '../../../component-fixtures/fixture-bots'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import type { Bot } from '../../../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { Toaster } from '../../ui/sonner'
import TabBar from '../TabBar'
import { beginBotChatStart } from '../../bots/bot-chat-start-generation'
import { useAppStore } from '@/store'
import { makeStructuredChatTab, makeTabGroup } from '@/store/slices/tabs/tab-group.test-fixture'

// A bot's home: the + menu searches the bot's chats where other workspaces search agents.
const bot: Bot = {
  id: 'release-helper',
  name: 'Release helper',
  hostId: 'local',
  folder: 'release-helper',
  folderWorkspaceId: 'fw-release-helper',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: {
    needsPermission: true,
    taskComplete: true,
    couldNotFinish: true
  },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'release-helper-chat',
  createdAt: 0,
  updatedAt: 0
}
const WORKSPACE_ID = folderWorkspaceKey(bot.folderWorkspaceId)
const GROUP_ID = 'bot-home-group'

const AGENTS = ['claude', 'codex'] as const

const noop = (): void => {}
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 250))

// This case's bot RPCs, so it checks only what its own Enter started; reset and rewired per case.
const sentRpcs: { method: string; params: unknown }[] = []
let releaseStart = (): void => {}
let runtimeBeforeCase: PropertyDescriptor | undefined

function recordBotRpcs(held?: StubBotCalls['held']): void {
  // Nothing an earlier case held carries over: its start is dropped and the shared notice taken back.
  releaseStart = noop
  beginBotChatStart('')()
  sentRpcs.length = 0
  runtimeBeforeCase = Object.getOwnPropertyDescriptor(window.api, 'runtime')
  stubBots([bot], undefined, {
    results: {
      'bots.session.start': { sessionId: 'side-chat' },
      'bots.chat.reset': { sessionId: 'home-chat' },
      // The open's activation tells the chat's host which tab this window shows.
      'session.tabs.activate': {}
    },
    record: (call) => sentRpcs.push({ method: call.method, params: call.params }),
    held
  })
}

// What the host's tab frame does once it has started a chat: the chat's tab lands in the Home, so
// the real open path finds and activates it as it would a host's.
function publishChatTab(sessionId: string): void {
  const tab = makeStructuredChatTab({
    id: `chat-tab-${sessionId}`,
    worktreeId: WORKSPACE_ID,
    entityId: sessionId,
    groupId: GROUP_ID,
    executionHostId: 'local'
  })
  useAppStore.setState((state) => ({
    unifiedTabsByWorktree: {
      ...state.unifiedTabsByWorktree,
      [WORKSPACE_ID]: [...(state.unifiedTabsByWorktree[WORKSPACE_ID] ?? []), tab]
    },
    groupsByWorktree: {
      ...state.groupsByWorktree,
      [WORKSPACE_ID]: [makeTabGroup({ id: GROUP_ID, worktreeId: WORKSPACE_ID, tabOrder: [tab.id] })]
    }
  }))
}

// A slow host: a chat's start waits until `releaseStart`, so the pending state can be seen; the
// release publishes the chat's tab first, as the host would.
function holdChatStarts(): void {
  recordBotRpcs((method) => {
    const sessionId =
      method === 'bots.session.start'
        ? 'side-chat'
        : method === 'bots.chat.reset'
          ? 'home-chat'
          : null
    return sessionId === null
      ? null
      : new Promise<void>((resolve) => {
          releaseStart = () => {
            publishChatTab(sessionId)
            resolve()
          }
        })
  })
}

// Put back the bridge's own property as it was, so cases never stack stubs on each other.
function restoreRuntime(): void {
  if (runtimeBeforeCase) {
    Object.defineProperty(window.api, 'runtime', runtimeBeforeCase)
  } else {
    Reflect.deleteProperty(window.api, 'runtime')
  }
}

// The row's own label, without the avatar's initial or the detail after it.
function resultLabels(): string[] {
  return [...document.querySelectorAll('[role="listbox"] [role="option"]')].map(
    (row) => row.querySelector(':scope > span.font-medium')?.textContent ?? ''
  )
}

function expect(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`${message}; results: ${JSON.stringify(resultLabels())}`)
  }
}

async function openMenuAndSearch(frame: HTMLElement, query: string): Promise<void> {
  const trigger = frame.querySelector<HTMLButtonElement>(
    '[data-contextual-tour-target="tab-create-menu"]'
  )
  trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  trigger?.click()
  // A cold first open loads the menu's content and the bot's chats before they show.
  await settleUntil(() => document.querySelector('[role="menu"] [role="menuitem"]') !== null)
  const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')
  if (input && query) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, query)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await settleUntil(() => document.querySelector('[role="listbox"] [role="option"]') !== null)
  }
  await settle()
}

/** Settles until `ready` holds, for at most about three seconds; the case's checks then report
 *  whatever did not arrive. */
async function settleUntil(ready: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 12 && !ready(); attempt += 1) {
    await settle()
  }
}

function searchCase(
  query: string,
  check: (frame: HTMLElement) => void | Promise<void>,
  setup: () => void = recordBotRpcs
) {
  return defineFixture({
    width: 420,
    store: {
      activeWorktreeId: WORKSPACE_ID,
      activeGroupIdByWorktree: { [WORKSPACE_ID]: GROUP_ID },
      folderWorkspaces: [
        makeFolderWorkspace({
          id: bot.folderWorkspaceId,
          projectGroupId: 'bots',
          name: bot.name,
          folderPath: `/home/me/.orca/bots/${bot.folder}`
        })
      ],
      detectedAgentIds: [...AGENTS],
      localDetectedAgentIdsByContext: {
        host: [...AGENTS],
        'host\u0000all-agents': [...AGENTS]
      },
      ensureDetectedAgents: async () => [...AGENTS]
    },
    setup,
    render: () => (
      <ConfirmationDialogProvider>
        <DndContext>
          <div className="@container/tab-strip h-[420px] bg-card">
            <div className="h-8">
              <TabBar
                tabs={[]}
                activeTabId={null}
                activeTabType="terminal"
                worktreeId={WORKSPACE_ID}
                groupId={GROUP_ID}
                groupActiveTabId={null}
                expandedPaneByTabId={{}}
                showAgentLaunchItems
                onActivate={noop}
                onClose={noop}
                onCloseOthers={noop}
                onCloseToRight={noop}
                onCloseToLeft={noop}
                onNewTerminalTab={noop}
                onNewBrowserTab={noop}
                onOpenEntry={async () => {}}
                onSetCustomTitle={noop}
                onSetTabColor={noop}
                onTogglePaneExpand={noop}
              />
            </div>
          </div>
        </DndContext>
        <Toaster />
      </ConfirmationDialogProvider>
    ),
    interact: async (frame) => {
      try {
        await openMenuAndSearch(frame, query)
        await check(frame)
      } finally {
        restoreRuntime()
      }
    }
  })
}

/** No query: New Home Chat and the side chats, as a list. */
export const noQuery = searchCase('', () => {
  const items = [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent)
  expect(
    items.some((text) => text?.includes('New Home Chat')) &&
      items.some((text) => text?.includes('New Codex Chat')),
    "An empty search lists the bot's chats"
  )
})

/** "codex": the Codex side chat leads, ahead of file and web rows, no other chat shows, and Enter
 *  starts that side chat with the bot. */
export const codex = searchCase('codex', async () => {
  const labels = resultLabels()
  expect(labels[0] === 'New Codex Chat', 'The Codex side chat ranks first')
  expect(
    !labels.some((label) => label === 'New Home Chat' || label === 'New Claude Code Chat'),
    'No other chat matches "codex"'
  )
  expect(
    ![...document.querySelectorAll('[role="menuitem"]')].some((item) =>
      item.textContent?.includes('Chat')
    ),
    'The unfiltered chat list hides while searching'
  )
  const before = sentRpcs.length
  document.querySelector<HTMLInputElement>('input[role="combobox"]')?.form?.requestSubmit()
  await settle()
  const starts = sentRpcs.slice(before).filter((rpc) => rpc.method === 'bots.session.start')
  const params = starts[0]?.params
  const startedCodex =
    typeof params === 'object' &&
    params !== null &&
    'botId' in params &&
    'agent' in params &&
    params.botId === bot.id &&
    params.agent === 'codex'
  expect(
    starts.length === 1 && startedCodex,
    `Enter starts one Codex side chat with ${bot.id} (sent ${JSON.stringify(sentRpcs.slice(before))})`
  )
})

/** "home": only New Home Chat. */
export const home = searchCase('home', () => {
  const chats = resultLabels().filter((label) => label.endsWith(' Chat'))
  expect(chats.length === 1 && chats[0] === 'New Home Chat', 'Only New Home Chat matches')
})

/** A word no chat has: no chat rows at all. */
export const noChatMatch = searchCase('readme', () => {
  expect(!resultLabels().some((label) => label.endsWith(' Chat')), 'No chat matches "readme"')
})

/** Picks a side chat while the host holds its start: the menu closes with focus back on +, and
 *  after a moment a "Starting chat…" notice shows. */
async function pickSlowSideChat(frame: HTMLElement): Promise<void> {
  const trigger = frame.querySelector('[data-contextual-tour-target="tab-create-menu"]')
  await settleUntil(() => menuItem('New Codex Chat') !== undefined)
  const sideChat = menuItem('New Codex Chat')
  sideChat?.focus()
  sideChat?.click()
  await settle()
  expect(!document.querySelector('[role="menu"]'), 'The menu closes at the pick')
  expect(document.activeElement === trigger, 'Focus goes back to + while the host starts it')
  await settle()
  await settle()
  expect(startingNoticeShown(), 'A slow start says the chat is starting')
  expect(document.activeElement === trigger, 'The notice leaves focus on +')
}

function startingNoticeShown(): boolean {
  return [...document.querySelectorAll('[data-sonner-toast]')].some((toast) =>
    toast.textContent?.includes('Starting chat…')
  )
}

/** A slow host, still starting the side chat: focus on +, the notice showing. */
export const slowStart = searchCase('', pickSlowSideChat, holdChatStarts)

/** The same slow start once the host answers: the notice clears. */
export const slowStartSettles = searchCase(
  '',
  async (frame) => {
    await pickSlowSideChat(frame)
    releaseStart()
    await settle()
    await settle()
    expect(!startingNoticeShown(), 'The notice clears once the start settles')
    const group = useAppStore.getState().groupsByWorktree[WORKSPACE_ID]?.[0]
    expect(
      group?.activeTabId === 'chat-tab-side-chat',
      `The started chat opens as the Home's active tab (active: ${group?.activeTabId ?? 'none'})`
    )
    const toasts = [...document.querySelectorAll('[data-sonner-toast]')].map(
      (toast) => toast.textContent ?? ''
    )
    expect(
      toasts.length === 0,
      `No error or other notice remains (toasts: ${JSON.stringify(toasts)})`
    )
  },
  holdChatStarts
)

function plusButton(frame: HTMLElement): HTMLElement | null {
  return frame.querySelector<HTMLElement>('[data-contextual-tour-target="tab-create-menu"]')
}

function menuItem(label: string): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
    item.textContent?.includes(label)
  )
}

function dialogButton(label: string): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>('[role="dialog"] button')].find(
    (button) => button.textContent?.trim() === label
  )
}

/** Picks New Home Chat once its row is there, then settles until the confirmation's buttons are:
 *  a cold first open mounts the row and the dialog lazily. */
async function pickNewHomeChat(): Promise<void> {
  await settleUntil(() => menuItem('New Home Chat') !== undefined)
  menuItem('New Home Chat')?.click()
  await settleUntil(() => dialogButton('Cancel') !== undefined)
}

async function pressKey(target: Element | null, key: string): Promise<void> {
  target?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  await settle()
}

/** "codex" + Enter while the host holds the start: the search path keeps focus on + as well. */
export const searchSlowStart = searchCase(
  'codex',
  async (frame) => {
    document.querySelector<HTMLInputElement>('input[role="combobox"]')?.form?.requestSubmit()
    await settle()
    expect(!document.querySelector('[role="menu"]'), 'The menu closes at Enter')
    expect(document.activeElement === plusButton(frame), 'Focus goes back to + from the search')
    await settle()
    await settle()
    expect(startingNoticeShown(), 'A slow start from the search says the chat is starting')
  },
  holdChatStarts
)

/** New Home Chat on the menu's first open: the confirmation takes focus, and Cancel hands it
 *  back to + with nothing started. */
export const homeChatCancel = searchCase(
  '',
  async (frame) => {
    await pickNewHomeChat()
    const cancel = dialogButton('Cancel')
    expect(Boolean(cancel), 'New Home Chat asks first')
    expect(document.activeElement === cancel, 'The confirmation holds focus as the menu closes')
    cancel?.click()
    await settle()
    expect(!document.querySelector('[role="dialog"]'), 'Cancel closes the confirmation')
    expect(document.activeElement === plusButton(frame), 'Cancel hands focus back to +')
    expect(!sentRpcs.some((rpc) => rpc.method === 'bots.chat.reset'), 'Cancel starts nothing')
  },
  holdChatStarts
)

/** The same on a later open of the menu, closed once with Escape first; Escape answers the
 *  confirmation too. */
export const homeChatCancelWarm = searchCase(
  '',
  async (frame) => {
    await pressKey(document.querySelector('[role="menu"]'), 'Escape')
    expect(!document.querySelector('[role="menu"]'), 'Escape closes the menu')
    plusButton(frame)?.focus()
    await pressKey(plusButton(frame), 'Enter')
    await pickNewHomeChat()
    await pressKey(document.querySelector('[role="dialog"]'), 'Escape')
    expect(!document.querySelector('[role="dialog"]'), 'Escape closes the confirmation')
    expect(document.activeElement === plusButton(frame), 'Escape hands focus back to +')
  },
  holdChatStarts
)

/** Confirming while the host is slow: focus on +, then the notice. */
export const homeChatSlowConfirm = searchCase(
  '',
  async (frame) => {
    await pickNewHomeChat()
    dialogButton('New Home Chat')?.click()
    await settle()
    expect(!document.querySelector('[role="dialog"]'), 'Confirming closes the confirmation')
    expect(document.activeElement === plusButton(frame), 'Confirming hands focus to +')
    await settle()
    await settle()
    expect(startingNoticeShown(), 'A slow Home Chat start says the chat is starting')
    expect(document.activeElement === plusButton(frame), 'The notice leaves focus on +')
  },
  holdChatStarts
)
