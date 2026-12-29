import { setRendererUiLanguage } from '@/i18n/i18n'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { stubUsageLimitFeed } from '../../../../component-fixtures/fixture-usage-limit-feed'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { Bot } from '../../../../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { ConfirmationDialogProvider } from '../../../dismiss/confirmation/confirmation-dialog'
import { BotRow } from './BotRow'
import { cn } from '@/lib/class-names'

const now = Date.now()
const MIN = 60_000

function bot(id: string): Bot {
  return {
    id,
    name: 'Eng - Dev Ops',
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: `chat-${id}`,
    createdAt: 1,
    updatedAt: 1
  }
}

const devOpsOn = bot('devops-on')
const devOpsOff = bot('devops-off')
const longName = {
  ...bot('long-name'),
  name: 'Eng - Release Coordination and Infrastructure Reviewer'
}
const owners = [devOpsOn, devOpsOff, longName]
const resumesBot = {
  ...longName,
  id: 'resumes',
  folderWorkspaceId: 'fw-resumes',
  chatSessionId: 'chat-resumes'
}
const LIMIT_RESET = now + 40 * MIN

const chats: AgentStatusEntry[] = [...owners, resumesBot].map((owner) => ({
  paneKey: chatPaneKey(`chat-${owner.id}`),
  worktreeId: folderWorkspaceKey(owner.folderWorkspaceId),
  agentType: 'claude',
  prompt: '',
  state: 'done',
  updatedAt: now - 240 * MIN,
  stateStartedAt: now - 240 * MIN,
  stateHistory: [],
  lastAssistantMessage: 'I removed nothing: none of the 31 qa-*-qg worktrees are stale.'
}))

/** Its Look around run stopped on the usage limit: the same mark whether Orca continues it or not. */
export const usageLimitRows = defineFixture({
  width: 640,
  store: {
    agentStatusByPaneKey: acceptedAgentStatuses(chats.map((entry) => [entry.paneKey, entry]))
  },
  setup: () => {
    publishBots(owners, { threadReplies: false, webhooks: undefined, waits: {} })
    stubUsageLimitFeed(
      owners.map((owner) => ({
        sessionId: `look-${owner.id}`,
        workspaceId: folderWorkspaceKey(owner.folderWorkspaceId),
        name: 'Look around',
        resetsAt: LIMIT_RESET,
        auto: owner === devOpsOn
      }))
    )
  },
  render: () => (
    <ConfirmationDialogProvider>
      <div className="flex flex-wrap items-start gap-4 bg-background p-3">
        {(
          [
            ['Auto-continue on', devOpsOn],
            ['Auto-continue off', devOpsOff],
            ['Longest name, narrow', longName]
          ] as const
        ).map(([label, owner]) => (
          <div key={label} className="flex flex-col gap-1.5">
            <div className="text-[11px] text-muted-foreground">{label}</div>
            <div
              className={cn(
                'flex flex-col rounded-lg border border-border bg-worktree-sidebar py-1 pr-1.5 text-worktree-sidebar-foreground',
                owner === longName ? 'w-[200px]' : 'w-[280px]'
              )}
            >
              <BotRow
                bot={owner}
                home={makeFolderWorkspace({
                  id: owner.folderWorkspaceId,
                  name: owner.name,
                  folderPath: `/bots/${owner.folder}`
                })}
                isActive={owner === devOpsOn}
                onOpen={() => {}}
              />
            </div>
          </div>
        ))}
      </div>
    </ConfirmationDialogProvider>
  )
})

function tipFixture(topPad: string, language?: 'de') {
  return defineFixture({
    width: 220,
    store: usageLimitRows.store,
    setup: () => {
      publishBots([resumesBot], { threadReplies: false, webhooks: undefined, waits: {} })
      stubUsageLimitFeed([
        {
          sessionId: 'look-resumes',
          workspaceId: folderWorkspaceKey(resumesBot.folderWorkspaceId),
          name: 'Look around',
          resetsAt: now + 2 * 24 * 60 * MIN,
          auto: true
        }
      ])
    },
    render: () => (
      <ConfirmationDialogProvider>
        <div
          className={cn(
            'flex w-[200px] flex-col bg-worktree-sidebar pr-1.5 text-worktree-sidebar-foreground',
            topPad
          )}
        >
          <BotRow
            bot={resumesBot}
            home={makeFolderWorkspace({
              id: resumesBot.folderWorkspaceId,
              name: resumesBot.name,
              folderPath: `/bots/${resumesBot.folder}`
            })}
            isActive={false}
            onOpen={() => {}}
          />
        </div>
      </ConfirmationDialogProvider>
    ),
    // Reached by keyboard, as Tab does: the tip opens on focus.
    interact: async (frame) => {
      if (language) {
        await setRendererUiLanguage(language)
        await new Promise((resolve) => setTimeout(resolve, 300))
      }
      const badge = frame.querySelector<HTMLElement>('[role="img"][tabindex="0"]')
      if (!badge) {
        throw new Error('Usage-limit badge missing')
      }
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
      badge.focus()
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
  })
}

/** A narrow sidebar: the tip wraps and shifts clear of the sidebar's left edge. */
export const usageLimitTipNarrow = tipFixture('pt-24')

/** At the window's top edge, as in a short window: the tip flips below the badge. */
export const usageLimitTipTopEdge = tipFixture('pt-0')

/** German UI: the tip's date follows the app's language, and the longer words wrap. */
export const usageLimitTipGerman = tipFixture('pt-24', 'de')
