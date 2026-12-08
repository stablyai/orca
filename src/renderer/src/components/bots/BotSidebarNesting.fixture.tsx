import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots, stubServerBots } from '../../component-fixtures/fixture-bots'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { mascotAvatar, type BotMascotId } from '../../../../shared/bot-avatar'
import type { Bot } from '../../../../shared/bot-types'
import {
  botChatFoldKey,
  type BotChatTreeRead,
  type BotChatTreeWorker
} from '../../../../shared/bots/bot-chat-tree'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey,
  type WorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { chat, NOW } from './bot-sidebar-entry-fixture'
import { pruneBotSidebarPaging } from './bot-sidebar-paging'
import { SidebarBotsSection } from './SidebarBotsSection'
import { pruneBotSidebarOlderChats } from './use-bot-sidebar-older-chats'

// Bots on a paired server, each chat's workers nested under it: the sidebar's deepest everyday tree.
const SERVER: ExecutionHostId = 'runtime:nest'

function bot(id: string, name: string, mascot: BotMascotId, sidebarOrder: number): Bot {
  return {
    id,
    name,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent: 'claude',
    avatar: mascotAvatar(mascot),
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: `home-${id}`,
    sidebarOrder,
    createdAt: 1,
    updatedAt: 1
  }
}

const docs = bot('nest-docs', 'Docs foreman', 'M1', 0)
const release = bot('nest-release', 'Release foreman', 'F1', 1)
const BOTS = [docs, release]

const here: Repo = {
  id: 'nest-repo',
  path: '/src/web',
  displayName: 'web',
  badgeColor: '#6366f1',
  addedAt: 1,
  executionHostId: SERVER
}

type Line = {
  name: string
  state: AgentStatusEntry['state']
  /** A workspace another worker made, listed under it. */
  parent?: string
}

const LINES: Line[] = [
  { name: 'minimal-palette-pass', state: 'working' },
  { name: 'review-kite-onboarding', state: 'working' },
  { name: 'upstream-sync-check', state: 'working' },
  { name: 'glass-inbox-polish', state: 'done' },
  { name: 'glass-fidelity-fixes', state: 'done' },
  { name: 'relay-log-tidy', state: 'done' },
  { name: 'kite-copy-pass', state: 'done' }
]
const WITH_CHILD: Line[] = [
  ...LINES.slice(0, 2),
  { name: 'search-index-rebuild', state: 'working' },
  { name: 'search-index-verify', state: 'working', parent: 'search-index-rebuild' }
]

const idOf = (name: string): string => `${here.id}::/${name}`

function worktreeOf({ name }: Line) {
  return makeWorktree({
    id: idOf(name),
    instanceId: `${name}-instance`,
    repoId: here.id,
    path: `/src/${name}`,
    displayName: name,
    hostId: SERVER
  })
}

const asWorker = ({ name, state }: Line): BotChatTreeWorker => ({
  key: name,
  title: name,
  state: state === 'done' ? 'done' : 'running',
  startedAt: NOW - 60_000,
  worktreeId: idOf(name)
})

function treeOf(owner: Bot, lines: Line[]): BotChatTreeRead {
  const roots = lines.filter((line) => !line.parent)
  const chatId = `home-${owner.id}`
  return {
    chats: [
      chat(
        chatId,
        'Home Chat',
        'home',
        {
          running: roots.filter((line) => line.state === 'working').map(asWorker),
          finished: roots.filter((line) => line.state === 'done').map(asWorker)
        },
        { tab: true, lastActiveAt: NOW - 20_000 }
      )
    ],
    workspaceChats: Object.fromEntries(roots.map((line) => [idOf(line.name), chatId]))
  }
}

const lineageOf = (child: string, parentKey: WorkspaceKey) => ({
  childWorkspaceKey: worktreeWorkspaceKey(idOf(child)),
  parentWorkspaceKey: parentKey,
  origin: 'orchestration' as const,
  capture: { source: 'orchestration-context' as const, confidence: 'explicit' as const },
  createdAt: 1
})

function scene(width: number, lines: Line[], selected?: string) {
  const trees = new Map([
    [docs.folderWorkspaceId, treeOf(docs, [])],
    [release.folderWorkspaceId, treeOf(release, lines)]
  ])
  const nested = lines.filter((line) => line.parent)
  return defineFixture({
    // The frame pads 16px a side.
    width: width + 32,
    store: {
      runtimeEnvironments: [
        {
          id: 'nest',
          name: 'build-server',
          createdAt: 1,
          updatedAt: 1,
          lastUsedAt: null,
          runtimeId: null,
          endpoints: [],
          preferredEndpointId: 'nest'
        }
      ],
      runtimeStatusByEnvironmentId: new Map([
        ['nest', { status: createCompatibleRuntimeStatusResponse('nest').result, checkedAt: 1 }]
      ]),
      repos: [here],
      ...(selected
        ? {
            activeWorktreeId: idOf(selected),
            activeWorkspaceKey: worktreeWorkspaceKey(idOf(selected)),
            activeWorkspaceExecutionHostId: SERVER
          }
        : {}),
      botChatFolds: { [botChatFoldKey(SERVER, release.id, `home-${release.id}`)]: 'open' },
      folderWorkspaces: BOTS.map((owner) =>
        makeFolderWorkspace({
          id: owner.folderWorkspaceId,
          projectGroupId: 'bots',
          name: owner.name,
          folderPath: `/home/me/.orca/bots/${owner.folder}`,
          executionHostId: SERVER
        })
      ),
      worktreesByRepo: { [here.id]: lines.map(worktreeOf) },
      workspaceLineageByChildKey: Object.fromEntries(
        lines.map((line) => [
          worktreeWorkspaceKey(idOf(line.name)),
          lineageOf(
            line.name,
            line.parent
              ? worktreeWorkspaceKey(idOf(line.parent))
              : folderWorkspaceKey(release.folderWorkspaceId)
          )
        ])
      ),
      worktreeLineageById: Object.fromEntries(
        nested.map((line) => [
          idOf(line.name),
          {
            worktreeId: idOf(line.name),
            worktreeInstanceId: `${line.name}-instance`,
            parentWorktreeId: idOf(line.parent!),
            parentWorktreeInstanceId: `${line.parent}-instance`,
            origin: 'orchestration' as const,
            capture: { source: 'orchestration-context' as const, confidence: 'explicit' as const },
            createdAt: 1
          }
        ])
      ),
      agentStatusByPaneKey: acceptedAgentStatuses(
        lines.map((line) => {
          const paneKey = chatPaneKey(`worker-${line.name}`)
          return [
            paneKey,
            {
              paneKey,
              worktreeId: idOf(line.name),
              agentType: 'claude',
              state: line.state,
              prompt: '',
              updatedAt: NOW - 10_000,
              stateStartedAt: NOW - 10_000,
              stateHistory: []
            }
          ]
        })
      )
    },
    setup: () => {
      pruneBotSidebarPaging(new Set())
      pruneBotSidebarOlderChats(new Set())
      setBotHostListing({
        hosts: [
          { hostId: 'local', state: 'live' },
          { hostId: SERVER, state: 'live' }
        ],
        updateNeeded: []
      })
      stubBots([])
      publishBots(BOTS, { threadReplies: false, webhooks: undefined }, SERVER)
      stubServerBots({ nest: BOTS })
      const servers = window.api.runtimeEnvironments
      const call = servers.call.bind(servers)
      Reflect.set(window.api, 'runtimeEnvironments', {
        ...servers,
        call: async (request: Parameters<typeof call>[0]) => {
          const params = request.params
          const botId =
            params && typeof params === 'object' && 'botId' in params ? String(params.botId) : ''
          const owner = BOTS.find((entry) => entry.id === botId)
          return request.method === 'bots.chatTree' && owner
            ? { ok: true, result: trees.get(owner.folderWorkspaceId) }
            : call(request)
        }
      })
    },
    render: () => (
      <ConfirmationDialogProvider>
        <div className="flex flex-col bg-worktree-sidebar py-2 pr-1.5 text-worktree-sidebar-foreground">
          <SidebarBotsSection onOpenBot={() => {}} />
        </div>
      </ConfirmationDialogProvider>
    )
  })
}

/** Every worker on the bot's own server, at the default sidebar width and at its narrowest. */
export const sameServer = scene(280, LINES)
export const sameServerNarrow = scene(220, LINES)

/** A worker's own child workspace keeps its tree line. */
export const workerWithChild = scene(280, WITH_CHILD)

/** The open worker's highlight. */
export const selectedWorker = scene(280, LINES, 'review-kite-onboarding')
