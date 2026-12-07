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
import { admitBotBoardSnapshot } from '../../../../../shared/bots/bot-board-snapshot'
import { BotDashboardBoard } from './BotDashboardBoard'
import { BotDashboardSettingsMenu } from './BotDashboardSettingsMenu'
import { useBotBoardSnapshot } from './bot-board-card-sources'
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
  const { snapshot, sources } = useBotBoardSnapshot(facts, groups)
  return (
    <div className="flex h-[520px] flex-col bg-worktree-sidebar">
      {sources}
      <BotDashboardBoard
        snapshot={snapshot}
        onOpenBot={() => {}}
        onClose={() => {}}
        containerClassName="h-full w-full bg-transparent"
        headerActions={<BotDashboardSettingsMenu onSwitchToPopout={() => {}} />}
      />
    </div>
  )
}

/** The pop-out window's view: the main window's snapshot after main admits it, with no close button. */
function PopoutWindow(): React.JSX.Element {
  const { facts, groups } = useBotDashboardFacts()
  const { snapshot, sources } = useBotBoardSnapshot(facts, groups)
  const relayed = admitBotBoardSnapshot(JSON.parse(JSON.stringify(snapshot)))
  return (
    <div className="flex h-[560px] flex-col">
      {sources}
      {relayed ? (
        <BotDashboardBoard
          snapshot={relayed}
          onOpenBot={() => {}}
          containerClassName="h-full w-full"
        />
      ) : (
        <p>Snapshot rejected</p>
      )}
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
    openMenu(frame, (button) => button.textContent?.includes('Filter') === true)
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
})

/** The board's settings: "Open as" In-window or Pop-out, as the Agent Dashboard's. */
export const settingsMenu = defineFixture({
  ...board,
  interact: async (frame) => {
    await setRendererUiLanguage('en')
    openMenu(frame, (button) => button.getAttribute('aria-label') === 'Bots board settings')
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
})

/** The Bots board in its own window, drawn from a relayed snapshot. */
export const popoutWindow = defineFixture({
  ...board,
  width: 960,
  render: () => (
    <ConfirmationDialogProvider>
      <PopoutWindow />
    </ConfirmationDialogProvider>
  )
})

function openMenu(frame: HTMLElement, match: (button: HTMLButtonElement) => boolean): void {
  ;[...frame.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]')]
    .find(match)
    ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
}
