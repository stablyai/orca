import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { Bot } from '../../../../../shared/bot-types'
import { mascotAvatar, type BotMascotId } from '../../../../../shared/bot-avatar'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { BotDashboardBoard } from './BotDashboardBoard'
import { useBotDashboardFacts } from './use-bot-dashboard-facts'

function bot(id: string, name: string, mascot: BotMascotId, order: number, paused = false): Bot {
  return {
    id,
    name,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent: 'claude',
    avatar: mascotAvatar(mascot),
    paused,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: `chat-${id}`,
    sidebarOrder: order,
    createdAt: 1,
    updatedAt: 1
  }
}

const BOTS = [
  bot('pm', 'Project manager', 'H1', 0),
  bot('triage', 'Triage bot', 'K2', 1),
  bot('release', 'Release manager', 'D1', 2),
  bot('docs', 'Docs bot', 'B1', 3),
  bot('notes', 'Notes bot', 'J1', 4),
  bot('lint', 'Lint bot', 'M1', 5, true)
]

const MINUTE = 60_000

function chat(
  owner: Bot,
  state: AgentStatusEntry['state'],
  ago: number,
  prompt: string,
  reply?: string
): AgentStatusEntry {
  const at = Date.now() - ago * MINUTE
  return {
    paneKey: chatPaneKey(`chat-${owner.id}`),
    worktreeId: folderWorkspaceKey(owner.folderWorkspaceId),
    agentType: 'claude',
    prompt,
    ...(reply ? { lastAssistantMessage: reply } : {}),
    state,
    updatedAt: at,
    stateStartedAt: at,
    stateHistory: []
  }
}

const ENTRIES = [
  chat(
    BOTS[0]!,
    'waiting',
    4,
    'Plan the bot dashboard release',
    'The branch is ready. Should I open the pull request upstream now, or wait for your review?'
  ),
  chat(
    BOTS[1]!,
    'working',
    1,
    'Sort the new issues from this morning',
    'Reading 12 new issues and labelling duplicates.'
  ),
  chat(
    BOTS[2]!,
    'working',
    9,
    'Build the Windows installer',
    'The build runs on the fork; I will post the link when it is done.'
  ),
  chat(
    BOTS[3]!,
    'done',
    52,
    'Update the install notes',
    'Done: the notes now cover the auto-update setting and how to go back.'
  ),
  chat(BOTS[4]!, 'done', 180, 'Summarize the meeting', 'Summary sent to your inbox.')
]

function Board(): React.JSX.Element {
  const { facts, groups } = useBotDashboardFacts()
  return (
    <div className="flex h-[520px] flex-col bg-worktree-sidebar">
      <BotDashboardBoard facts={facts} groups={groups} onOpenBot={() => {}} onClose={() => {}} />
    </div>
  )
}

/** Six bots across the three columns: one asking its owner, two working, three quiet (one paused). */
export const board = defineFixture({
  width: 1100,
  store: {
    folderWorkspaces: BOTS.map((owner) =>
      makeFolderWorkspace({
        id: owner.folderWorkspaceId,
        projectGroupId: 'bots',
        name: owner.name,
        folderPath: `/home/me/.orca/bots/${owner.folder}`,
        isUnread: owner.id === 'docs'
      })
    ),
    agentStatusByPaneKey: acceptedAgentStatuses(ENTRIES.map((entry) => [entry.paneKey, entry]))
  },
  interact: async () => {
    await setRendererUiLanguage('en')
  },
  setup: () =>
    stubBots(BOTS, undefined, {
      results: {
        'bots.activity': {
          activity: { workers: [], inProgress: [], completed: [], automations: [], waits: [] }
        },
        'pairedServerAsks.list': { cards: [] }
      }
    }),
  render: () => (
    <ConfirmationDialogProvider>
      <Board />
    </ConfirmationDialogProvider>
  )
})

export const boardFrench = defineFixture({
  ...board,
  interact: async () => {
    await setRendererUiLanguage('fr')
  }
})

/** The Filter menu open, as the agents board's. */
export const filterMenu = defineFixture({
  ...board,
  interact: async (frame) => {
    await setRendererUiLanguage('en')
    frame
      .querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
})
