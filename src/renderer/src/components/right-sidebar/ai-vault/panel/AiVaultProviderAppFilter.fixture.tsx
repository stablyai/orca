import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { VaultSessionRow } from '../session-list/AiVaultSessionRow'
import { AiVaultPanelHeader } from './AiVaultPanelHeader'
import { DEFAULT_AI_VAULT_SESSION_LIMIT } from '../session-list/ai-vault-session-limit'
import { DEFAULT_AI_VAULT_GROUP } from '../scope/ai-vault-view-defaults'
import { filterAiVaultSessions } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-filters'
import {
  AI_VAULT_AGENTS,
  type AiVaultAgent,
  type AiVaultSession,
  type AiVaultSessionProviderApp
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  getLocalExecutionHostLabel,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../../shared/execution-host/execution-host'

function noop(): void {}

type Seed = {
  agent: AiVaultAgent
  title: string
  text: string
  providerApp?: AiVaultSessionProviderApp
}

const CHAT: AiVaultSessionProviderApp = { automation: false, archived: false }
const SCHEDULED: AiVaultSessionProviderApp = { automation: true, archived: false }
const ARCHIVED: AiVaultSessionProviderApp = { automation: false, archived: true }

// Invented rows: chats a person started, scheduled and headless runs, an archived chat, and one no app record covers.
const SEEDS: Seed[] = [
  {
    agent: 'claude',
    title: 'Refactor the export pipeline',
    text: 'Split the writer into two stages.',
    providerApp: CHAT
  },
  {
    agent: 'claude',
    title: 'Nightly dependency audit',
    text: 'No outdated packages found.',
    providerApp: SCHEDULED
  },
  {
    agent: 'codex',
    title: 'Fix flaky upload test',
    text: 'The retry now waits for the lock.',
    providerApp: CHAT
  },
  {
    agent: 'claude',
    title: 'Nightly dependency audit',
    text: 'Two patch updates are available.',
    providerApp: SCHEDULED
  },
  {
    agent: 'codex',
    title: 'Summarize build log',
    text: 'Build passed in 4m 12s.',
    providerApp: { automation: true, archived: false }
  },
  {
    agent: 'claude',
    title: 'Draft release notes',
    text: 'Grouped the changes by area.',
    providerApp: ARCHIVED
  },
  {
    agent: 'claude',
    title: 'Investigate slow startup',
    text: 'Most of the time goes to the cache warm-up.'
  },
  {
    agent: 'codex',
    title: 'Summarize build log',
    text: 'Build failed: lint errors.',
    providerApp: { automation: true, archived: false }
  }
]

function vaultSession(seed: Seed, index: number): AiVaultSession {
  const id = `demo-${index}`
  return {
    id: `local:${seed.agent}:${id}`,
    executionHostId: 'local',
    agent: seed.agent,
    sessionId: id,
    title: seed.title,
    cwd: '/repos/demo',
    branch: 'main',
    model: null,
    filePath: `/tmp/${id}.jsonl`,
    codexHome: null,
    createdAt: null,
    updatedAt: new Date(Date.UTC(2026, 11, 8, 15, 50 - index * 7)).toISOString(),
    modifiedAt: '2026-12-08T15:50:00.000Z',
    messageCount: 12 + index * 5,
    totalTokens: 0,
    previewMessages: [{ role: 'assistant', text: seed.text, timestamp: null }],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: '',
    subagent: null,
    ...(seed.providerApp ? { providerApp: seed.providerApp } : {})
  }
}

const SESSIONS = SEEDS.map(vaultSession)

function Panel({ hide }: { hide: boolean }): React.JSX.Element {
  const rows = filterAiVaultSessions(SESSIONS, {
    query: '',
    agents: AI_VAULT_AGENTS,
    scope: 'all',
    sort: 'updated',
    activeWorktreePaths: [],
    hideEmptySessions: false,
    hideAutomationAndArchived: hide
  })
  return (
    <div className="@container/ai-vault flex flex-col bg-sidebar">
      <AiVaultPanelHeader
        query=""
        loading={false}
        hasScanResult
        activeWorktreePath="/repos/demo"
        activeProjectKey="demo"
        scope="all"
        executionHostScope={LOCAL_EXECUTION_HOST_ID}
        hostScopeOptions={[{ id: LOCAL_EXECUTION_HOST_ID, label: getLocalExecutionHostLabel() }]}
        agents={AI_VAULT_AGENTS}
        group={DEFAULT_AI_VAULT_GROUP}
        hideEmptySessions={false}
        hideAutomationAndArchived={hide}
        sessionLimit={DEFAULT_AI_VAULT_SESSION_LIMIT}
        adjustmentCount={hide ? 0 : 1}
        onQueryChange={noop}
        onScopeChange={noop}
        onExecutionHostScopeChange={noop}
        onAgentEnabledChange={noop}
        onAllAgentsEnabledChange={noop}
        onGroupChange={noop}
        onHideEmptySessionsChange={noop}
        onHideAutomationAndArchivedChange={noop}
        onSessionLimitChange={noop}
        onReset={noop}
        onRefresh={noop}
      />
      <div className="px-3 py-1.5 text-[11px] text-muted-foreground">
        {rows.length} of {SESSIONS.length} sessions
      </div>
      <div className="divide-y divide-border">
        {rows.map((session) => (
          <VaultSessionRow
            key={session.id}
            session={session}
            liveState={null}
            resumeStartup={{ command: '' }}
            realHomeResumeStartup={{ command: '' }}
            worktreeInfo={null}
            vaultScope="all"
            detailsExpanded={false}
            resumeDisabled
            onToggleDetails={noop}
            showJumpToWorktree={false}
            onResume={noop}
            resumeLabel="Resume"
            resumeActions={{
              worktree: { worktreeId: null, disabled: true },
              newTab: { worktreeId: null, disabled: true }
            }}
            onResumeInWorktree={noop}
            onResumeInNewTab={noop}
            onCopyId={noop}
          />
        ))}
      </div>
    </div>
  )
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 150))

async function openViewMenu(): Promise<void> {
  const trigger = document.querySelector<HTMLElement>(
    'button[aria-label="Session History view options"]'
  )
  trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  await settle()
  // The agent list fills the menu; scroll to the view toggles at its end.
  const menu = document.querySelector<HTMLElement>('[role="menu"]')
  if (menu) {
    menu.scrollTop = menu.scrollHeight
  }
  await settle()
}

export const hidden = defineFixture({ width: 360, render: () => <Panel hide /> })

export const shown = defineFixture({ width: 360, render: () => <Panel hide={false} /> })

export const viewMenu = defineFixture({
  width: 360,
  render: () => (
    <div className="h-[30rem]">
      <Panel hide />
    </div>
  ),
  interact: openViewMenu
})
