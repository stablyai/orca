import { defineFixture } from '../../component-fixtures/component-fixture'
import {
  BotPanelFrame,
  botPanelPage,
  stubBotPanel,
  fixtureCos
} from '../../component-fixtures/fixture-bot-panel'
import {
  ACTIVITY,
  CHATS,
  DESCRIPTION,
  bot,
  outer,
  setCaption,
  stubEmptyPairedAsks,
  stubHomePanel,
  stubSoul,
  wait,
  waitFor,
  waitForText
} from '../../component-fixtures/fixture-bot-description'
import { setBotHostListing, publishBots, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import NativeChatView from '../native-chat/NativeChatView'
import {
  getOrCreateStructuredReadOwner,
  retireStructuredAgentSessionReadOwner,
  structuredReadOwnerKey
} from '../native-chat/session/structured/read/structured-agent-session-read-owner-registry'
import type {
  StructuredAgentSessionReadOwner,
  StructuredAgentSessionReadSnapshot
} from '../native-chat/session/structured/read/structured-agent-session-read-owner-contract'
import { EMPTY_STRUCTURED_AGENT_SESSION } from '../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Bot } from '../../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'

const HOME_CHAT_SESSION = 'chat-cos'
const HOME_CHAT_TAB = 'fixture-home-chat-tab'
const HOME_CHAT_USER_MESSAGE = "Plan next week's launch and who owns each step."
const HOME_CHAT_REPLY = 'Drafted the launch checklist and asked Priya to own the rollout note.'
const LOCAL_TARGET = { kind: 'local' } as const
const homeWorktree = folderWorkspaceKey(bot.folderWorkspaceId)

const REMOTE_HOST: ExecutionHostId = 'runtime:m4'
const LOCAL_BOT_HOME = 'fw-same-id-local'
const REMOTE_BOT_HOME = 'fw-same-id-remote'
const SAME_ID = 'bot-same-id'
const LOCAL_WORKSPACE = folderWorkspaceKey(LOCAL_BOT_HOME)
const REMOTE_WORKSPACE = folderWorkspaceKey(REMOTE_BOT_HOME)
const LOCAL_BOT: Bot = stampBotHost(LOCAL_EXECUTION_HOST_ID, {
  ...fixtureCos,
  id: SAME_ID,
  name: 'Marketing - Local',
  folderWorkspaceId: LOCAL_BOT_HOME,
  chatSessionId: 'chat-same-id-local'
})
const REMOTE_BOT: Bot = stampBotHost(REMOTE_HOST, {
  ...fixtureCos,
  id: SAME_ID,
  name: 'Marketing - Remote',
  folderWorkspaceId: REMOTE_BOT_HOME,
  chatSessionId: 'chat-same-id-remote'
})

function seedHomeChat(): void {
  const nonce = Date.now()
  const message = (
    sequence: number,
    role: 'user' | 'assistant',
    text: string
  ): AgentJournalRenderItem => ({
    itemId: `fixture-home-message-${sequence}`,
    revision: 1,
    sequence,
    observedAt: nonce + sequence,
    body: { kind: 'message', role, blocks: [{ type: 'text', text }] }
  })
  const snapshot: StructuredAgentSessionReadSnapshot = {
    state: {
      ...EMPTY_STRUCTURED_AGENT_SESSION,
      status: 'ready',
      items: [message(1, 'user', HOME_CHAT_USER_MESSAGE), message(2, 'assistant', HOME_CHAT_REPLY)]
    },
    loadingOlder: false,
    olderHistoryGeneration: 0,
    initialHistoryAutoLoad: false,
    current: true
  }
  const noSubscription = () => () => {}
  const owner: StructuredAgentSessionReadOwner = {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    activate: noSubscription,
    retain: noSubscription,
    retainHistory: noSubscription,
    subscribeCommandsChanged: noSubscription,
    trimHistory: () => {},
    dispose: () => {},
    loadOlder: async () => 'exhausted',
    admit: async () => {},
    trackSend: () => ({ issue: () => {}, settle: () => {} }),
    publishCreated: () => {}
  }
  retireStructuredAgentSessionReadOwner(HOME_CHAT_SESSION, LOCAL_TARGET)
  getOrCreateStructuredReadOwner(
    structuredReadOwnerKey(HOME_CHAT_SESSION, LOCAL_TARGET),
    () => owner
  )
}

/** The bot's real Home Chat transcript with messages beside the Home tab's SOUL.md description. */
export const homeChatWithDescription = defineFixture({
  width: 1000,
  store: {
    ...botPanelPage(true, 'working'),
    unifiedTabsByWorktree: {
      [homeWorktree]: [
        makeStructuredChatTab({
          id: HOME_CHAT_TAB,
          worktreeId: homeWorktree,
          entityId: HOME_CHAT_SESSION,
          agentSessionAgent: 'claude',
          label: 'Home'
        })
      ]
    }
  },
  setup: () => {
    stubHomePanel(DESCRIPTION)()
    seedHomeChat()
  },
  interact: async (frame) => {
    const description = await waitFor(frame, '[data-bot-description]')
    if (description.textContent !== DESCRIPTION) {
      throw new Error('Home tab description does not match SOUL.md')
    }
    await waitForText(frame, HOME_CHAT_USER_MESSAGE)
    await waitForText(frame, HOME_CHAT_REPLY)
    const message = Array.from(frame.querySelectorAll('*')).find(
      (element) => element.textContent === HOME_CHAT_REPLY
    )
    if (!message) {
      throw new Error('Home Chat message is not a rendered message element')
    }
    setCaption(
      frame,
      'Home Chat transcript: 2 rendered messages · right sidebar Home tab: SOUL.md description'
    )
    await wait(200)
  },
  render: () => (
    <ConfirmationDialogProvider>
      <div>
        <div className="flex h-[720px] gap-3">
          <div className="min-w-0 flex-1 overflow-hidden rounded-md border border-border bg-background">
            <NativeChatView
              mode="structured"
              agent="claude"
              tabId={HOME_CHAT_TAB}
              sessionId={HOME_CHAT_SESSION}
              target={LOCAL_TARGET}
              isVisible
              isFocusedGroup
            />
          </div>
          <div className="w-[340px] shrink-0">
            <BotPanelFrame />
          </div>
        </div>
        <div data-bot-fixture-caption="" className="pt-1 text-2xs text-muted-foreground" />
      </div>
    </ConfirmationDialogProvider>
  )
})

/** Answers the offline paired host's reads with empty data so only its unreachable SOUL matters. */
function stubOfflineRemoteHost(): void {
  const environments = window.api.runtimeEnvironments
  const results: Record<string, unknown> = {
    'bots.activity': { activity: ACTIVITY },
    'bots.chatTree': { chats: [], workspaceChats: {} },
    'bots.items.owner.list': { items: [], counts: {}, seenEventId: 'e0' },
    'bots.list': { bots: [REMOTE_BOT] },
    'bots.groups.list': { groups: [] },
    'bots.upNext.unseen': { unseen: {} },
    'pairedServerAsks.list': { cards: [] },
    'pairedServerAsks.servers': { servers: [] },
    'status.get': createCompatibleRuntimeStatusResponse('m4').result
  }
  Reflect.set(window.api, 'runtimeEnvironments', {
    ...(typeof environments === 'object' && environments !== null ? environments : {}),
    call: async ({ method }: { method: string }) =>
      method in results
        ? { ok: true, result: results[method] }
        : { ok: false, error: { code: 'method_not_found', message: method } }
  })
}

/** Switching to another host's bot with the same id must not show the previous host's description. */
export const hostSwitchOffline = defineFixture({
  width: outer(340),
  store: {
    ...botPanelPage(true, 'working'),
    activeWorktreeId: LOCAL_WORKSPACE,
    activeWorkspaceKey: LOCAL_WORKSPACE,
    folderWorkspaces: [
      makeFolderWorkspace({
        id: LOCAL_BOT_HOME,
        projectGroupId: 'bots',
        name: LOCAL_BOT.name,
        folderPath: `/home/me/.orca/bots/${LOCAL_BOT.folder}`,
        executionHostId: LOCAL_EXECUTION_HOST_ID
      }),
      makeFolderWorkspace({
        id: REMOTE_BOT_HOME,
        projectGroupId: 'bots',
        name: REMOTE_BOT.name,
        folderPath: `/home/me/.orca/bots/${REMOTE_BOT.folder}`,
        executionHostId: REMOTE_HOST
      })
    ]
  },
  setup: () => {
    setBotHostListing({
      hosts: [
        { hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' },
        { hostId: REMOTE_HOST, state: 'offline' }
      ],
      updateNeeded: []
    })
    stubBotPanel(ACTIVITY, LOCAL_BOT, CHATS, [])()
    stubEmptyPairedAsks()
    publishBots([REMOTE_BOT], undefined, REMOTE_HOST)
    stubSoul(DESCRIPTION)
    stubOfflineRemoteHost()
  },
  interact: async (frame) => {
    const initial = await waitFor(frame, '[data-bot-description]')
    if (initial.textContent !== DESCRIPTION) {
      throw new Error('Local bot description missing before the switch')
    }
    useAppStore.setState({
      activeWorktreeId: REMOTE_WORKSPACE,
      activeWorkspaceKey: REMOTE_WORKSPACE
    })
    await waitForText(frame, REMOTE_BOT.name)
    await wait(300)
    if (frame.querySelector('[data-bot-description]') || frame.innerText.includes(DESCRIPTION)) {
      throw new Error('Previous host description still shown for the offline target bot')
    }
    setCaption(
      frame,
      'Switched to same-id bot on runtime:m4 (offline): previous host description not shown'
    )
  },
  render: () => (
    <div>
      <BotPanelFrame />
      <div data-bot-fixture-caption="" className="pt-1 text-2xs text-muted-foreground" />
    </div>
  )
})
