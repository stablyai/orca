import { defineFixture } from '../../component-fixtures/component-fixture'
import type { Repo } from '../../../../shared/repository/repo-types'
import type {
  ArchivedWorktreeChatEntry,
  ArchivedWorktreeChatMessage
} from '../../../../shared/archived-worktree-chats/archived-worktree-chat-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { useArchivedWorktreeChatsStore } from './archived-worktree-chats-store'
import { ArchivedChatItemRowView, ArchivedChatsToggleRowView } from './ArchivedChatsSidebarRows'
import ArchivedWorktreeChatPreviewDialog from './ArchivedWorktreeChatPreviewDialog'
import { Checkbox } from '@/components/ui/checkbox'

const NOW = Date.now()

const SAMPLE_REPO: Repo = {
  id: 'repo-orca',
  path: '/Users/dev/projects/orca',
  displayName: 'orca',
  badgeColor: '',
  addedAt: NOW - 86_400_000,
  kind: 'git'
}

const SAMPLE_ENTRIES: ArchivedWorktreeChatEntry[] = [
  {
    id: `${LOCAL_EXECUTION_HOST_ID}:claude:session-auth-refactor`,
    repoId: SAMPLE_REPO.id,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    agent: 'claude',
    providerSessionId: 'session-auth-refactor',
    orcaJournalSessionId: 'journal-auth-refactor',
    transcriptFilePath:
      '/Users/dev/.claude/projects/-Users-dev-orca-wt/session-auth-refactor.jsonl',
    title: 'Refactor OAuth token refresh and session rotation',
    originWorktreeName: 'herring',
    originBranch: 'feat/oauth-refresh',
    originPath: '/Users/dev/orca/workspaces/orca/herring',
    archivedAt: NOW - 25 * 60_000,
    lastActivityAt: NOW - 30 * 60_000,
    fallbackPreview: {
      firstUserPrompt: 'Audit the OAuth refresh flow and prevent concurrent rotation races.',
      lastAssistantExcerpt: 'Added single-flight token refresh locking and unit tests.',
      messageCount: 6
    }
  },
  {
    id: `${LOCAL_EXECUTION_HOST_ID}:codex:session-sidebar-perf`,
    repoId: SAMPLE_REPO.id,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    agent: 'codex',
    providerSessionId: 'session-sidebar-perf',
    orcaJournalSessionId: 'journal-sidebar-perf',
    transcriptFilePath: null,
    title: 'Profile virtualized sidebar scroll anchoring',
    originWorktreeName: 'mackerel',
    originBranch: 'perf/sidebar-scroll',
    originPath: '/Users/dev/orca/workspaces/orca/mackerel',
    archivedAt: NOW - 3 * 3_600_000,
    lastActivityAt: NOW - 4 * 3_600_000,
    lastResumedAt: NOW - 40 * 60_000,
    fallbackPreview: {
      firstUserPrompt: 'Check why scroll jumps when toggling a group header.',
      lastAssistantExcerpt: 'Replaced native overflow anchoring with TanStack scroll correction.',
      messageCount: 4
    }
  }
]

const SAMPLE_MESSAGES: ArchivedWorktreeChatMessage[] = [
  {
    id: 'm1',
    role: 'user',
    text: 'Audit the OAuth refresh flow and prevent concurrent rotation races when two tabs refresh at the same time.',
    timestamp: new Date(NOW - 45 * 60_000).toISOString()
  },
  {
    id: 'm2',
    role: 'assistant',
    thinking:
      'Inspecting refreshSessionToken() callers across IPC and renderer auth middleware to see where concurrent 401 responses trigger duplicate refresh requests.',
    text: 'I traced the race to `refreshSessionToken()` creating an independent fetch per 401 response. I introduced a per-account in-flight promise map so concurrent callers coalesce onto a single refresh call, and added regression tests for parallel refresh and retry backoff.',
    timestamp: new Date(NOW - 38 * 60_000).toISOString(),
    toolCalls: [
      {
        name: 'Read',
        inputPreview: 'src/main/auth/token-refresh.ts',
        outputPreview: 'Read 142 lines'
      },
      {
        name: 'Edit',
        inputPreview: 'src/main/auth/token-refresh.ts (+28/-9)',
        outputPreview: 'Applied single-flight refresh lock'
      }
    ]
  },
  {
    id: 'm3',
    role: 'user',
    text: 'Great, make sure a rejected refresh clears the in-flight entry so the next attempt can retry cleanly.',
    timestamp: new Date(NOW - 32 * 60_000).toISOString()
  },
  {
    id: 'm4',
    role: 'assistant',
    text: 'Wrapped the in-flight promise cleanup in a `finally` block and verified with `pnpm test token-refresh.test.ts` — all 9 cases pass.',
    timestamp: new Date(NOW - 30 * 60_000).toISOString()
  }
]

export const deleteDialogOption = defineFixture({
  width: 440,
  render: () => (
    <div className="space-y-3 rounded-lg border border-border bg-background p-5">
      <div className="space-y-1">
        <div className="text-sm font-semibold text-foreground">
          Delete worktree &quot;herring&quot;?
        </div>
        <p className="text-xs text-muted-foreground">
          This removes the linked worktree directory from disk while keeping your branch history.
        </p>
      </div>
      <label className="flex cursor-pointer items-center gap-2 rounded-md border border-border/70 bg-muted/30 px-3 py-2 text-xs text-foreground select-none">
        <Checkbox checked />
        <span>Keep 2 native chat(s) in project archive</span>
      </label>
    </div>
  )
})

export const sidebarSection = defineFixture({
  width: 280,
  store: {
    repos: [SAMPLE_REPO]
  },
  setup: () => {
    useArchivedWorktreeChatsStore.setState({
      entries: SAMPLE_ENTRIES,
      expandedGroupKeys: { [`${LOCAL_EXECUTION_HOST_ID}::${SAMPLE_REPO.id}`]: true },
      previewEntryId: null,
      hydrated: true
    })
  },
  render: () => (
    <div className="rounded-lg border border-border bg-worktree-sidebar py-2">
      <ArchivedChatsToggleRowView
        row={{
          type: 'archived-chats-toggle',
          key: 'archived-toggle:local:repo-orca',
          groupKey: `${LOCAL_EXECUTION_HOST_ID}::${SAMPLE_REPO.id}`,
          repoId: SAMPLE_REPO.id,
          hostId: LOCAL_EXECUTION_HOST_ID,
          count: SAMPLE_ENTRIES.length,
          expanded: true,
          groupDepth: 0
        }}
      />
      {SAMPLE_ENTRIES.map((entry) => (
        <ArchivedChatItemRowView
          key={entry.id}
          row={{
            type: 'archived-chat-item',
            key: `archived-item:${entry.id}`,
            groupKey: `${LOCAL_EXECUTION_HOST_ID}::${SAMPLE_REPO.id}`,
            entry,
            groupDepth: 0
          }}
        />
      ))}
    </div>
  )
})

export const previewDialog = defineFixture({
  width: 960,
  store: {
    repos: [SAMPLE_REPO]
  },
  setup: () => {
    useArchivedWorktreeChatsStore.setState({
      entries: SAMPLE_ENTRIES,
      expandedGroupKeys: { [`${LOCAL_EXECUTION_HOST_ID}::${SAMPLE_REPO.id}`]: true },
      previewEntryId: SAMPLE_ENTRIES[0].id,
      hydrated: true
    })
    window.api.archivedWorktreeChats = {
      load: async () => ({ version: 1, entries: SAMPLE_ENTRIES }),
      save: async (entries) => ({ version: 1, entries }),
      readTranscript: async () => ({
        source: 'journal',
        messages: SAMPLE_MESSAGES
      }),
      prepareCrossDirectoryResume: async () => ({
        strategy: 'remapped',
        sessionId: 'remapped-session-id',
        filePath: '/Users/dev/.claude/projects/-Users-dev-orca-new/remapped-session-id.jsonl'
      })
    }
  },
  render: () => (
    <div className="h-[680px] bg-background">
      <ArchivedWorktreeChatPreviewDialog />
    </div>
  )
})
