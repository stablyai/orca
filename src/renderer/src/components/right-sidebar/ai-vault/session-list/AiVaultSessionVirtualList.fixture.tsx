import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import { AiVaultSessionVirtualList } from './AiVaultSessionVirtualList'

const noop = (): void => {}
const DAY_MS = 86_400_000

const ROWS: { title: string; preview: string; messages: number; subagent?: true }[] = [
  { title: 'Rebase the sync branches', preview: 'Rebased both branches.', messages: 102 },
  { title: 'Ampere', preview: 'Updated the four failing test files.', messages: 5, subagent: true },
  { title: 'Archimedes', preview: 'Updated the sleep callers.', messages: 6, subagent: true },
  { title: 'Confucius', preview: 'Resolved the reported files.', messages: 5, subagent: true },
  { title: 'Helmholtz', preview: 'Regenerated the catalog.', messages: 1, subagent: true },
  { title: 'Tidy the onboarding checklist', preview: 'Grouped the steps.', messages: 24 },
  { title: 'Locke', preview: 'Updated the moved imports.', messages: 2, subagent: true },
  { title: 'Volta', preview: 'Moved the runtime helpers.', messages: 3, subagent: true },
  { title: 'Faraday', preview: 'Checked the staging guard.', messages: 2, subagent: true },
  { title: 'Trim the release notes', preview: 'Cut the duplicate entries.', messages: 12 }
]

function session(row: (typeof ROWS)[number], index: number): AiVaultSession {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the list reads only these fields.
  return {
    id: `local:codex:${index}`,
    executionHostId: 'local',
    agent: 'codex',
    sessionId: `session-${index}`,
    title: row.title,
    cwd: '/repos/orca',
    branch: 'main',
    model: 'gpt-5',
    filePath: `/tmp/session-${index}.jsonl`,
    codexHome: null,
    createdAt: null,
    updatedAt: new Date(Date.now() - DAY_MS).toISOString(),
    modifiedAt: 0,
    messageCount: row.messages,
    totalTokens: 0,
    previewMessages: [
      {
        role: 'assistant',
        text: `${row.preview} Every remaining check passes and the branch is ready for review.`
      }
    ],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: '',
    subagentSource: row.subagent ? 'codex' : undefined,
    subagent: null
  } as unknown as AiVaultSession
}

const SESSIONS = ROWS.map(session)

function SessionList({
  grouped = false,
  count = SESSIONS.length,
  selectable = false,
  empty = false
}: {
  grouped?: boolean
  count?: number
  selectable?: boolean
  empty?: boolean
}): React.JSX.Element {
  const sessions = SESSIONS.slice(0, count)
  const groups = grouped
    ? [
        { key: 'orca', label: 'orca', sessions: sessions.slice(0, 3) },
        { key: 'docs', label: 'docs', sessions: sessions.slice(3) }
      ]
    : [{ key: 'all', label: null, sessions }]
  return (
    <div className="scrollbar-sleek-parent @container/ai-vault flex h-[560px] flex-col border-l border-sidebar-border bg-sidebar">
      <AiVaultSessionVirtualList
        groups={groups}
        collapsedGroups={new Set()}
        insetGroupScrollbar
        loading={count === 0 && !empty}
        sessionsCount={count}
        filteredSessionsCount={count}
        noAgentsSelected={false}
        error={null}
        vaultScope="workspace"
        buildResumeStartup={() => ({ command: 'codex resume' })}
        getOriginalPaneTarget={() => null}
        isStructuredSessionOpen={() => false}
        getSessionLiveState={() => null}
        getWorktreeInfo={() => null}
        getSessionResumeState={() => ({
          blocked: false,
          worktreeId: 'repo-1::/repos/orca',
          usesSessionWorktree: true
        })}
        getSessionResumeActions={() => ({
          worktree: { worktreeId: null, disabled: true },
          newTab: { worktreeId: null, disabled: true }
        })}
        getSessionResumeInChat={() => ({ available: true, workspaceId: 'repo-1::/repos/orca' })}
        onToggleGroup={noop}
        onJumpToOriginalPane={noop}
        onJumpToWorktree={noop}
        onResume={noop}
        onContinueInNewSession={noop}
        onResumeInNewChat={noop}
        onResumeInNewCli={noop}
        onCopyResume={noop}
        onCopyId={noop}
        onCopyPath={noop}
        onOpenLog={noop}
        onRevealLog={noop}
        onOpenCwd={noop}
        onRevealArtifacts={noop}
        onRequestDelete={noop}
        keyboardRef={selectable ? { current: null } : undefined}
      />
    </div>
  )
}

export const flat = defineFixture({ width: 425, render: () => <SessionList /> })
export const grouped = defineFixture({ width: 425, render: () => <SessionList grouped /> })
export const narrow = defineFixture({ width: 240, render: () => <SessionList grouped /> })
export const short = defineFixture({ width: 425, render: () => <SessionList count={3} /> })
export const selected = defineFixture({ width: 425, render: () => <SessionList selectable /> })
export const loading = defineFixture({ width: 425, render: () => <SessionList count={0} /> })
export const expanded = defineFixture({
  width: 425,
  render: () => <SessionList />,
  interact: (frame) =>
    frame.querySelector<HTMLElement>('[data-index="1"] .group\\/session-row')?.click()
})
export const empty = defineFixture({ width: 425, render: () => <SessionList count={0} empty /> })
