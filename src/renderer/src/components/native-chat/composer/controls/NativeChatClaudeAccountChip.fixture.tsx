import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { createEmptyRateLimitState } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { ProviderRateLimits } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ClaudeManagedAccount } from '../../../../../../shared/agent-accounts/managed-account-types'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { NativeChatClaudeAccountChip } from './NativeChatClaudeAccountChip'

function usage(
  accountId: string,
  session: number,
  weekly: number,
  fable?: number
): ProviderRateLimits {
  const window = (usedPercent: number, windowMinutes: number) => ({
    usedPercent,
    windowMinutes,
    resetsAt: Date.now() + windowMinutes * 20_000,
    resetDescription: null
  })
  return {
    provider: 'claude',
    status: 'ok',
    error: null,
    updatedAt: Date.now(),
    session: window(session, 300),
    weekly: window(weekly, 10080),
    ...(fable === undefined ? {} : { fableWeekly: window(fable, 10080) }),
    usageMetadata: { readingAccount: { accountId, runtime: 'host', wslDistro: null } }
  }
}

function account(id: string, email: string): ClaudeManagedAccount {
  return {
    id,
    email,
    managedAuthPath: `/preview/${id}`,
    managedAuthRuntime: 'host',
    authMethod: 'subscription-oauth',
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }
}

function chipFixture(chosen: string | null) {
  const repo: Repo = {
    id: 'chip-preview',
    path: '/preview/orca',
    displayName: 'orca',
    badgeColor: '',
    addedAt: 1,
    kind: 'git',
    executionHostId: 'local',
    projectGroupId: 'client'
  }
  const group: ProjectGroup = {
    id: 'client',
    name: 'Client work',
    parentPath: null,
    parentGroupId: null,
    createdFrom: 'manual',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 1,
    updatedAt: 1,
    executionHostId: 'local',
    claudeAccount: { kind: 'managed', accountId: 'work' }
  }
  const worktreeId = `${repo.id}::${repo.path}`
  return defineFixture({
    width: 420,
    store: {
      repos: [repo],
      projectGroups: [group],
      settings: {
        ...getDefaultSettings('/preview'),
        claudeManagedAccounts: [
          account('work', 'work@example.com'),
          account('personal', 'me@example.com'),
          account('spare', 'spare@example.com')
        ],
        activeClaudeManagedAccountId: 'personal'
      },
      rateLimits: {
        ...createEmptyRateLimitState({ claude: usage('personal', 34, 61, 12) }),
        inactiveClaudeAccounts: [
          {
            accountId: 'work',
            rateLimits: usage('work', 100, 72),
            updatedAt: 1,
            isFetching: false
          },
          { accountId: 'spare', rateLimits: null, updatedAt: 1, isFetching: true }
        ]
      }
    },
    interact: (frame) => {
      frame
        .querySelector<HTMLButtonElement>('button[data-native-chat-claude-account]')
        ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    },
    render: () => (
      <div className="flex h-[720px] items-end justify-end bg-background p-3">
        <NativeChatClaudeAccountChip
          accountId="work"
          local
          control={{
            chosen,
            hasConversation: true,
            beforeCreate: false,
            pick: async () => {}
          }}
          worktreeId={worktreeId}
          repoId={repo.id}
          textClassName="min-w-0 truncate text-2xs"
        />
      </div>
    )
  })
}

export const followsGroup = chipFixture(null)
export const chosenForChat = chipFixture('personal')
