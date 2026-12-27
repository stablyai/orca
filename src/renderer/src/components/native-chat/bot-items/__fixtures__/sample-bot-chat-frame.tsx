// Draws one of the sample bike shop's chats as the app does, from journal rows, with its message box and
// running workers. Every read is answered here, so no agent runs and nothing leaves the page.
import { useEffect, useMemo, useState } from 'react'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { mascotAvatar } from '#shared/bot-avatar'
import type { Bot } from '#shared/bot-types'
import { projectStructuredAgentSessionMessages } from '@/runtime/native-chat/session-read/structured-agent-session-message-projection'
import { selectStructuredAgentTurnBars } from '#shared/agent-session/view/structured-agent-session-turn-timing'
import { createSampleBikeShop, type SampleChatName } from './sample-bike-shop'
import { SAMPLE_BOT, SAMPLE_FOLDER, SAMPLE_OTHER_BOT, SAMPLE_PICTURES } from './sample-cast'
import { SAMPLE_CHAT_TITLES } from './front-desk-chat'
import { stubBots } from '@/component-fixtures/fixture-bots'
import { subscribeThroughCall } from '@/component-fixtures/fixture-runtime-subscribe'
import { fixtureTeammate } from '../../native-chat-timeline-fixture-data'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { AppState } from '@/store/types'
import { NativeChatMessageList } from '../../NativeChatMessageList'
import type { NativeChatLiveSession } from '../../session/terminal/read/native-chat-live-session-contract'
import { NativeChatVisualOwnerContext } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { NativeChatMarkdownImageOwnerContext } from '../../media/images/native-chat-markdown-image-owner'
import {
  NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
  nativeChatAppearanceStyle
} from '../../appearance/native-chat-appearance-style'
import { NativeChatComposer } from '../../composer/NativeChatComposer'
import type { NativeChatStructuredComposerTransport } from '../../composer/submit/native-chat-structured-composer-transport'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { NativeChatDock } from '../../pane/dock/NativeChatDock'
import { SampleWorkerChip } from './SampleWorkerChip'

const shop = createSampleBikeShop()
const LOCAL = { kind: 'local' as const }

const juniper: Bot = {
  ...fixtureTeammate(SAMPLE_BOT.id, SAMPLE_BOT.name),
  avatar: mascotAvatar('G1'),
  chatSessionId: SAMPLE_BOT.chatId
}
const basil: Bot = {
  ...fixtureTeammate(SAMPLE_OTHER_BOT.id, SAMPLE_OTHER_BOT.name),
  avatar: mascotAvatar('B1'),
  chatSessionId: SAMPLE_OTHER_BOT.chatId
}
const WORKSPACE_ID = folderWorkspaceKey(juniper.folderWorkspaceId)
const FILES = { target: LOCAL, worktreeId: WORKSPACE_ID, worktreePath: SAMPLE_FOLDER }
const IMAGE_OWNER = {
  fileLinkContext: {
    worktreeId: WORKSPACE_ID,
    worktreePath: SAMPLE_FOLDER,
    runtimeEnvironmentId: null
  },
  runtimeContext: FILES,
  isVisible: true,
  sessionId: SAMPLE_BOT.chatId
}

export const SAMPLE_CHAT_STORE: Partial<AppState> = {
  workspaceSessionReady: true,
  activeWorktreeId: WORKSPACE_ID,
  activeWorkspaceKey: WORKSPACE_ID,
  rightSidebarOpen: false,
  folderWorkspaces: [
    makeFolderWorkspace({
      id: juniper.folderWorkspaceId,
      projectGroupId: 'bots',
      name: juniper.name,
      folderPath: SAMPLE_FOLDER
    })
  ]
}

function answer(method: string, params: unknown): unknown {
  switch (method) {
    case 'bots.items.owner.list':
      return { items: shop.items, counts: {}, seenEventId: 'e0' }
    case 'bots.items.owner.show': {
      const asked =
        typeof params === 'object' && params && 'item' in params ? String(params.item) : ''
      const item = shop.items.find(({ uid, number }) => uid === asked || String(number) === asked)
      return item && { item, events: [] }
    }
    case 'agentSession.subscribeStatus':
      return {
        type: 'snapshot',
        sessions: [],
        conversationNames: Object.entries(SAMPLE_CHAT_TITLES).map(
          ([sessionId, conversationName]) => ({ sessionId, conversationName })
        )
      }
    default:
      return undefined
  }
}

export function setupSampleChat(): void {
  window.localStorage.removeItem('orca.bots.panelFolds')
  stubBots([juniper, basil], undefined, {
    results: { 'pairedServerAsks.list': { cards: [] } }
  })
  const runtime = window.api.runtime
  const fallback = runtime.call
  Reflect.set(window.api, 'runtime', {
    ...runtime,
    call: async (request: Parameters<typeof fallback>[0]) => {
      const result = answer(request.method, request.params)
      return result === undefined
        ? fallback(request)
        : { ok: true, result, _meta: { runtimeId: 'sample' } }
    },
    subscribe: subscribeThroughCall
  })
  Reflect.set(window.api.fs, 'readFile', async ({ filePath }: { filePath: string }) => {
    const svg = SAMPLE_PICTURES[filePath.split('/').at(-1) ?? '']
    if (!svg) {
      throw new Error(`Not in the sample folder: ${filePath}`)
    }
    return { content: btoa(svg), isBinary: true, isImage: true, mimeType: 'image/svg+xml' }
  })
}

const noTransport: NativeChatStructuredComposerTransport = {
  capturePresentation: () => () => true,
  send: () => false,
  dispatchCommand: async () => ({ handled: false, accepted: false, error: null }),
  optionsSurface: {
    getSnapshot: () => [],
    setOption: async () => ({ snapshot: [] }),
    invokeAction: async () => ({ snapshot: [] }),
    subscribe: () => () => {}
  },
  optionSnapshot: [],
  onError: () => {},
  runtime: 'local',
  sessionId: SAMPLE_BOT.chatId,
  worktreeId: WORKSPACE_ID,
  runtimeEnvironmentId: null
}

/** The sample's own clock while it is drawn, so ages and the running turn read the same every run. */
function useSampleClock(): void {
  const [restore] = useState(() => {
    const real = Date.now
    const opened = real()
    Date.now = () => shop.now + 25_000 + (real() - opened)
    return () => {
      Date.now = real
    }
  })
  useEffect(() => restore, [restore])
}

export function SampleBotChatFrame({
  chat: name,
  height,
  workers
}: {
  chat: SampleChatName
  height: number
  workers: number
}): React.JSX.Element {
  useSampleClock()
  const { sessionId, items, submissions } = shop.chats[name]
  const [{ messages, settledTurns }] = useState(() => ({
    messages: projectStructuredAgentSessionMessages(items, [], submissions),
    ...selectStructuredAgentTurnBars(items, submissions, null)
  }))
  const session: NativeChatLiveSession = {
    agent: 'claude',
    sessionId,
    status: 'ready',
    readPhase: 'ready',
    hasMore: false,
    loadingEarlier: false,
    olderHistoryGeneration: 0,
    loadEarlier: async () => 'applied',
    messages
  }
  const visualOwner = useMemo(
    () => ({ target: LOCAL, sessionId, worktreeId: WORKSPACE_ID }),
    [sessionId]
  )
  const theme = document.documentElement.classList.contains('dark') ? 'dark' : 'light'
  return (
    <NativeChatVisualOwnerContext.Provider value={visualOwner}>
      <NativeChatMarkdownImageOwnerContext value={IMAGE_OWNER}>
        <div
          data-native-chat-root=""
          className={`${NATIVE_CHAT_APPEARANCE_ROOT_CLASS} relative flex min-w-0 flex-col [container-type:size]`}
          style={{ ...nativeChatAppearanceStyle({ theme }), height }}
        >
          <NativeChatMessageList
            workerChip={workers > 0 ? <SampleWorkerChip count={workers} /> : null}
            session={session}
            journalItems={items}
            journalSubmissions={submissions}
            isWorking={false}
            workingStartedAt={null}
            settledTurns={settledTurns}
            expandSignal={false}
            structuredAttachments
            runtimeContext={FILES}
            turnBot={null}
          />
          <NativeChatDock>
            <NativeChatComposer
              terminalTabId={sessionId}
              paneKey={sessionId}
              draftScopeKey={structuredAgentSessionDraftScopeKey(sessionId)}
              targetPtyId={null}
              agent="claude"
              structuredTransport={noTransport}
            />
          </NativeChatDock>
        </div>
      </NativeChatMarkdownImageOwnerContext>
    </NativeChatVisualOwnerContext.Provider>
  )
}
