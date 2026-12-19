import { defineFixture } from '../../../component-fixtures/component-fixture'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import type { Bot } from '../../../../../shared/bot-types'
import type {
  ParentBotNotesSendTarget,
  SiblingNotesSendAgentTarget
} from '@/lib/agent-session/messaging/bot-family-notes-send-targets'
import { ReviewNotesBotFamilyMenuSections } from './ReviewNotesBotFamilyMenuItems'

const parentBot: Bot = {
  id: 'bot-claw',
  name: 'Claw',
  hostId: 'local',
  folder: 'claw',
  folderWorkspaceId: 'fw-claw',
  agent: 'codex',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'claw-home',
  createdAt: 0,
  updatedAt: 0
}

const activeParentBotTarget: ParentBotNotesSendTarget = {
  bot: parentBot,
  targetWorktreeId: 'folder:fw-claw',
  sessionId: 'claw-thread-1',
  chatTitle: 'Slack #frontend',
  isHomeChat: false,
  liveState: 'replying',
  linkedItem: {
    uid: 'item-42',
    number: 42,
    title: 'Allow sending annotations to parent Bot',
    status: 'working',
    chatId: 'claw-thread-1',
    chatTitle: 'Slack #frontend',
    chatKind: 'thread',
    chatGone: false
  },
  status: 'eligible'
}

const offlineParentBotTarget: ParentBotNotesSendTarget = {
  ...activeParentBotTarget,
  liveState: 'idle',
  status: 'disabled',
  disabledReason: 'Bot host is offline'
}

const siblingRows: {
  target: SiblingNotesSendAgentTarget
  dotState: 'working' | 'waiting' | 'permission' | 'idle'
}[] = [
  {
    dotState: 'working',
    target: {
      paneKey: 'tab-sib-1:leaf-1',
      tabId: 'tab-sib-1',
      messageTarget: {
        kind: 'structured-session',
        sessionId: 'sess-sib-1',
        worktreeId: 'wt-sib-1'
      },
      agentType: 'claude',
      tabTitle: 'Fix login redirect',
      status: 'eligible',
      targetWorktreeId: 'wt-sib-1',
      workspaceLabel: 'fix-auth-flow',
      branch: 'fix/auth-flow'
    }
  },
  {
    dotState: 'idle',
    target: {
      paneKey: 'tab-sib-2:leaf-1',
      tabId: 'tab-sib-2',
      messageTarget: {
        kind: 'terminal',
        tabId: 'tab-sib-2',
        leafId: 'leaf-1',
        worktreeId: 'wt-sib-2'
      },
      agentType: 'codex',
      tabTitle: 'Codex',
      status: 'eligible',
      targetWorktreeId: 'wt-sib-2',
      workspaceLabel: 'api-contract-tests',
      branch: 'feat/api-contract'
    }
  }
]

function CurrentAgentRow(): React.JSX.Element {
  return (
    <DropdownMenuItem variant="create" className="min-w-[240px]">
      <AgentStateDot state="idle" size="sm" className="shrink-0" />
      <AgentTypeIcon agentType="codex" size={14} />
      <span className="grid max-w-[300px] min-w-0 flex-1 text-left">
        <span className="truncate">Review modal spacing</span>
        <span className="text-2xs truncate font-normal text-muted-foreground">
          Codex · Idle · 2m ago
        </span>
      </span>
    </DropdownMenuItem>
  )
}

function NewAgentPlaceholder(): React.JSX.Element {
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuLabel>New agent</DropdownMenuLabel>
      <DropdownMenuItem variant="create" className="min-w-[240px]">
        <AgentTypeIcon agentType="claude" size={14} />
        <span>Claude Code</span>
      </DropdownMenuItem>
      <DropdownMenuItem variant="create" className="min-w-[240px]">
        <AgentTypeIcon agentType="codex" size={14} />
        <span>Codex</span>
      </DropdownMenuItem>
    </>
  )
}

function menuFrame(height: number, children: React.JSX.Element) {
  return defineFixture({
    width: 340,
    render: () => (
      <div className="bg-background p-4" style={{ height }}>
        <DropdownMenu defaultOpen modal={false}>
          <DropdownMenuTrigger asChild>
            <Button variant="secondary" size="sm">
              Send 2 notes
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-[280px]">
            {children}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    )
  })
}

export const beforeStandardMenu = menuFrame(
  260,
  <>
    <DropdownMenuLabel>Send notes to</DropdownMenuLabel>
    <CurrentAgentRow />
    <NewAgentPlaceholder />
  </>
)

export const afterParentBotAndSiblings = menuFrame(
  470,
  <>
    <DropdownMenuLabel>Send notes to</DropdownMenuLabel>
    <CurrentAgentRow />
    <ReviewNotesBotFamilyMenuSections
      parentBotTarget={activeParentBotTarget}
      siblingRows={siblingRows}
      hasCurrentTargets
      hasPrompt
      onSendToParentBot={() => {}}
      onSendToSibling={() => {}}
    />
    <NewAgentPlaceholder />
  </>
)

export const afterParentBotOffline = menuFrame(
  340,
  <>
    <DropdownMenuLabel>Send notes to</DropdownMenuLabel>
    <CurrentAgentRow />
    <ReviewNotesBotFamilyMenuSections
      parentBotTarget={offlineParentBotTarget}
      siblingRows={[]}
      hasCurrentTargets
      hasPrompt
      onSendToParentBot={() => {}}
      onSendToSibling={() => {}}
    />
    <NewAgentPlaceholder />
  </>
)
