import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots, stubServerBots } from '../../component-fixtures/fixture-bots'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { environment, status } from '../sidebar/worktree-list/listing/host-status-test-fixtures'
import { syncBotHostListing } from '@/lib/bot-host-listing'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import {
  chatPaneKey,
  structuredAgentSessionTabId
} from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { getLineageGroupKey } from '../../../../shared/sidebar-list/sections/group-keys'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { BotSidebarEntry } from './BotSidebarEntry'
import { chat } from './bot-sidebar-entry-fixture'

const server = environment('sample')
const online = { status: { ...status(server.id), capabilities: ['bots.mobile.v1'] }, checkedAt: 1 }
const offline = { status: null, checkedAt: 1 }
function listHost(live: boolean) {
  syncBotHostListing(
    {
      runtimeEnvironments: [server],
      runtimeEnvironmentCatalogHydrated: false,
      folderWorkspaces: [],
      runtimeStatusByEnvironmentId: new Map([[server.id, live ? online : offline]])
    },
    false
  )
}

const storedBot = makeTestBot()
const bot = stampBotHost('runtime:sample', storedBot)
const home = makeFolderWorkspace({ id: bot.folderWorkspaceId, executionHostId: bot.hostId })
const side = chat('sample-notes', 'Notebook', 'side', {}, { tab: true })
const workspace = makeWorktree({
  id: 'catalog::/catalog/notes',
  repoId: 'catalog',
  instanceId: 'notes-instance',
  hostId: bot.hostId
})
const link = { chatId: side.chatId, workspaceId: workspace.id, instanceId: 'notes-instance' }
const worker = 'sample-writer'
const paneKey = chatPaneKey(worker)
const now = Date.now()

async function waitForFold(frame: HTMLElement, state: 'working' | 'idle' | 'offline') {
  for (let attempt = 0; attempt < 60; attempt++) {
    const fold = frame.querySelector('button[aria-label][aria-expanded="false"]')
    if (
      state === 'offline'
        ? !fold
        : fold && fold.hasAttribute('aria-describedby') === (state === 'working')
    ) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`The folded row did not reach ${state}`)
}

function foldedPlacement(transition: 'reconnect' | 'close' | 'visibility') {
  let closed = false
  let linked = true
  return defineFixture({
    width: 260,
    store: {
      runtimeEnvironments: [server],
      runtimeStatusByEnvironmentId: new Map([[server.id, online]]),
      folderWorkspaces: [home],
      collapsedGroups: new Set([getLineageGroupKey(folderWorkspaceKey(home.id))]),
      worktreesByRepo: { catalog: [workspace] },
      agentStatusByPaneKey: acceptedAgentStatuses([
        [
          paneKey,
          {
            paneKey,
            worktreeId: workspace.id,
            agentType: 'codex',
            state: 'working',
            prompt: '',
            updatedAt: now,
            stateStartedAt: now,
            stateHistory: []
          }
        ]
      ]),
      unifiedTabsByWorktree: {
        [workspace.id]: [
          makeStructuredChatTab({
            id: structuredAgentSessionTabId(worker),
            entityId: worker,
            worktreeId: workspace.id
          })
        ]
      },
      structuredChatSleptAtByPaneKey: { [paneKey]: null }
    },
    setup() {
      closed = false
      linked = true
      replaceRuntimeEnvironmentRevisions([server])
      stubBots([])
      listHost(true)
      if (transition === 'reconnect') {
        listHost(false)
      }
      stubServerBots({ [server.id]: [storedBot] })
      const api = window.api.runtimeEnvironments
      const call = api.call.bind(api)
      Reflect.set(window.api, 'runtimeEnvironments', {
        ...api,
        call: (request: Parameters<typeof call>[0]) =>
          request.method === 'bots.chatTree'
            ? Promise.resolve({
                ok: true,
                result: {
                  chats: [{ ...side, closed, tab: !closed }],
                  workspaceChats: {},
                  workspaceLinks: !closed && linked ? [link] : []
                }
              })
            : call(request)
      })
    },
    render: () => (
      <ConfirmationDialogProvider>
        <BotSidebarEntry bot={bot} home={home} isActive={false} onOpen={() => {}} />
      </ConfirmationDialogProvider>
    ),
    async interact(frame) {
      if (transition === 'reconnect') {
        await waitForFold(frame, 'offline')
        listHost(true)
      }
      await waitForFold(frame, 'working')
      if (transition === 'reconnect') {
        listHost(false)
        await waitForFold(frame, 'offline')
        linked = false
        listHost(true)
      } else if (transition === 'close') {
        closed = true
        emitBotsChangedWindowEvent(bot.hostId, { botIds: [bot.id], kinds: ['chats'] })
      } else {
        linked = false
        emitBotsChangedWindowEvent(bot.hostId, { botIds: [bot.id], kinds: ['workspaceLinks'] })
      }
      await waitForFold(frame, 'idle')
      if (transition === 'close') {
        closed = false
        emitBotsChangedWindowEvent(bot.hostId, { botIds: [bot.id], kinds: ['chats'] })
        await waitForFold(frame, 'working')
      } else if (transition === 'visibility') {
        linked = true
        emitBotsChangedWindowEvent(bot.hostId, { botIds: [bot.id], kinds: ['workspaceLinks'] })
        await waitForFold(frame, 'working')
      }
    }
  })
}

export const reconnected = foldedPlacement('reconnect')
export const closedSideChat = foldedPlacement('close')
export const restoredWorkspace = foldedPlacement('visibility')
