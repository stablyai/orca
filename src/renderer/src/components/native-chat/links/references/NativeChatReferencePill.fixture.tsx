import { useMemo } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import {
  botPanelPage,
  fixtureCos,
  stubBotPanel
} from '../../../../component-fixtures/fixture-bot-panel'
import { rememberRepoSlug, repoSlugCacheKey } from '@/lib/workspace/catalog/repo-slug-cache'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { githubRepoIdentityKey } from '../../../../../../shared/github/repositories/repository-identity-key'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import type { GitLabWorkItem } from '../../../../../../shared/gitlab/gitlab-types'
import type { AgentStatusState } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { BotItemStatus } from '#shared/bots/items/bot-items'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { NativeChatMarkdown } from '../../markdown/NativeChatMarkdown'
import { NativeChatVisualOwnerContext } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { githubPreviewRepoAuthorityKey } from '../previews/native-chat-github-route-repo'
import { NativeChatLinkPeekContext } from '../previews/native-chat-link-peek-context'

const now = Date.now()
const hoursAgo = (hours: number): string => new Date(now - hours * 3_600_000).toISOString()
const HOME = `folder:${fixtureCos.folderWorkspaceId}`

const APP: Repo = {
  id: 'repo-app',
  path: '/home/fixture/app',
  displayName: 'app',
  badgeColor: '#3b82f6',
  addedAt: 0
}
const TOOLS: Repo = {
  ...APP,
  id: 'repo-tools',
  path: '/home/fixture/tools',
  displayName: 'tools',
  gitRemoteIdentity: {
    canonicalKey: 'gitlab.com/acme/platform/tools',
    remoteName: 'origin',
    remoteUrl: 'git@gitlab.com:acme/platform/tools.git'
  }
}

const gitHubItem = (
  type: 'pr' | 'issue',
  number: number,
  state: GitHubWorkItem['state'],
  title: string,
  rest: Partial<GitHubWorkItem> = {}
): Omit<GitHubWorkItem, 'repoId'> => ({
  id: `${type}-${number}`,
  type,
  number,
  title,
  state,
  url: `https://github.com/acme/app/${type === 'pr' ? 'pull' : 'issues'}/${number}`,
  labels: [],
  updatedAt: hoursAgo(3),
  author: 'sam-dev',
  authorAvatarUrl: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#7c3aed"/></svg>')}`,
  ...rest
})
const GITHUB = [
  gitHubItem('pr', 412, 'open', 'Share dialog: view-only links by default', {
    additions: 214,
    deletions: 37,
    checksStatus: 'success',
    checksSummary: { state: 'success', total: 12, passed: 12, failed: 0, pending: 0, neutral: 0 },
    reviewDecision: 'APPROVED'
  }),
  gitHubItem('pr', 398, 'merged', 'Share dialog scaffolding'),
  gitHubItem('pr', 415, 'draft', 'Copy-link button'),
  gitHubItem('pr', 377, 'closed', 'Share by email'),
  gitHubItem('issue', 401, 'open', 'Viewers can edit shared links', { labels: ['bug'] }),
  gitHubItem('issue', 390, 'closed', 'Dialog traps focus', { stateReason: 'completed' })
]

const gitLabItem = (
  type: 'mr' | 'issue',
  number: number,
  state: GitLabWorkItem['state'],
  title: string
): Omit<GitLabWorkItem, 'repoId'> => ({
  id: `gitlab-${type}-${number}`,
  type,
  number,
  title,
  state,
  url: '',
  labels: ['release'],
  updatedAt: hoursAgo(20),
  author: 'robin-ops',
  ...(type === 'mr'
    ? {
        checksSummary: {
          state: 'success',
          total: 0,
          passed: 0,
          failed: 0,
          pending: 0,
          neutral: 0,
          scope: 'pipeline'
        }
      }
    : {})
})
const GITLAB = [
  gitLabItem('mr', 58, 'merged', 'Pin the runner image'),
  gitLabItem('mr', 61, 'opened', 'Cache package downloads between jobs'),
  gitLabItem('issue', 12, 'closed', 'Nightly job runs twice')
]

const ITEMS: Record<string, [BotItemStatus, string]> = {
  '7': ['needs_you', 'Pick the default link type'],
  '8': ['working', 'Write the release notes'],
  '9': ['done', 'Export the share metrics']
}

const AGENTS: [string, AgentStatusState, string, 'claude' | 'codex'][] = [
  ['188b6b69-0000-4000-8000-000000000001', 'working', 'Fix the share dialog tests', 'claude'],
  ['188b6b69-0000-4000-8000-000000000002', 'done', 'Review the link API', 'codex'],
  ['188b6b69-0000-4000-8000-000000000003', 'waiting', 'Plan the rollout', 'claude']
]
const WORKTREE = 'repo-app::/home/fixture/app'

const agentTab = ([id, , title, agent]: (typeof AGENTS)[number]): Tab => ({
  id: `tab-${id}`,
  entityId: id,
  worktreeId: WORKTREE,
  executionHostId: 'local',
  groupId: 'group',
  contentType: 'agent-session',
  agentSessionAgent: agent,
  label: title,
  customLabel: title,
  color: null,
  sortOrder: 0,
  createdAt: 1
})

const store = {
  ...botPanelPage(false, 'working'),
  repos: [APP, TOOLS],
  unifiedTabsByWorktree: { [WORKTREE]: AGENTS.map(agentTab) },
  agentStatusByPaneKey: acceptedAgentStatuses(
    AGENTS.map(([id, state, prompt, agentType]) => {
      const paneKey = chatPaneKey(id)
      return [
        paneKey,
        {
          paneKey,
          worktreeId: WORKTREE,
          agentType,
          state,
          prompt,
          lastAssistantMessage:
            'Two of the three failing tests pass now; the last one needs a fix.',
          updatedAt: now - 4 * 60_000,
          stateStartedAt: now - 4 * 60_000,
          stateHistory: []
        }
      ]
    })
  )
}

const NO_ACTIVITY = { workers: [], inProgress: [], completed: [], automations: [], waits: [] }

/** The item number a request names. */
function askedItem(params: unknown): string {
  return typeof params === 'object' && params !== null && 'item' in params
    ? String(params.item)
    : ''
}

/** `signedIn` false: every lookup fails, as offline or without a sign-in. */
function setup(signedIn = true): () => void {
  return () => {
    stubBotPanel(NO_ACTIVITY)()
    const key = repoSlugCacheKey(APP)
    if (key) {
      rememberRepoSlug(key, githubRepoIdentityKey({ owner: 'acme', repo: 'app' }))
    }
    window.api.gh.workItemByOwnerRepo = async ({ number }) =>
      (signedIn && GITHUB.find((item) => item.number === number)) || null
    window.api.gl.workItemByPath = async ({ iid }) =>
      (signedIn && GITLAB.find((item) => item.number === iid)) || null
    const runtime = window.api.runtime
    const fallback = runtime.call
    Reflect.set(window.api, 'runtime', {
      ...runtime,
      call: async (request: Parameters<typeof fallback>[0]) => {
        const number = askedItem(request.params)
        const item = request.method === 'bots.items.owner.show' && ITEMS[number]
        if (!item) {
          return fallback(request)
        }
        const [status, title] = item
        return {
          ok: true,
          result: {
            item: {
              uid: number,
              number: Number(number),
              owner: { botId: fixtureCos.id, name: fixtureCos.name },
              title,
              status,
              description: 'View-only or editable links when someone presses Share.',
              wait: null,
              links: [],
              question: null,
              lastActivityAt: now - 3_600_000
            },
            events: []
          }
        }
      }
    })
  }
}

const [working, done, asking] = AGENTS.map(([id]) => id)
const REPLY = `The fix is in [the view-only change](https://github.com/acme/app/pull/412), which builds on https://github.com/acme/app/pull/398 and closes https://github.com/acme/app/issues/401. The button itself is still a draft in https://github.com/acme/app/pull/415, and https://github.com/acme/app/pull/377 was dropped. The focus bug, https://github.com/acme/app/issues/390, is done.

On GitLab, https://gitlab.com/acme/platform/tools/-/merge_requests/58 is in and [the cache change](https://gitlab.com/acme/platform/tools/-/merge_requests/61) waits for review, so https://gitlab.com/acme/platform/tools/-/issues/12 can close.

- orca_session_id:${working} is on the tests, orca_session_id:${done} has finished its review and [the rollout plan](orca_session_id:${asking}) needs you.
- [Ask CoS](orca://bot/bot-cos) about [the default link type](item:7), [the release notes](item:8) or [the metrics](item:9).

[Pip again][cos] reads the same as a reference link, and dispatch:ctx_1/../x stays text.

[cos]: orca://bot/bot-cos

Code stays as it is: \`https://github.com/acme/app/pull/412\`. So does a [plain link](https://example.com) and an [unknown host](https://code.example.org/acme/app/issues/3).`

function Reply({ content = REPLY }: { content?: string }): React.JSX.Element {
  const peek = useMemo(
    () => ({
      githubRepo: null,
      githubRoutingAuthorityKey: githubPreviewRepoAuthorityKey(APP),
      webPreviews: { runtimeEnvironmentId: null }
    }),
    []
  )
  return (
    <NativeChatVisualOwnerContext
      value={{ target: { kind: 'local' }, sessionId: 'chat-cos', worktreeId: HOME }}
    >
      <NativeChatLinkPeekContext value={peek}>
        <div className="native-chat-appearance p-6 pb-40 text-sm text-chat-foreground">
          <NativeChatMarkdown content={content} variant="document" />
        </div>
      </NativeChatLinkPeekContext>
    </NativeChatVisualOwnerContext>
  )
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const hover = (words: string) => async (frame: HTMLElement) => {
  await wait(400)
  const pill = [...frame.querySelectorAll('[data-chat-reference]')].find((element) =>
    element.textContent?.includes(words)
  )
  if (!pill) {
    throw new Error(`Missing pill ${words}`)
  }
  pill.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
  await wait(1200)
}
const settle = (): Promise<void> => wait(600)

/** Every kind of pill in one reply. */
export const kinds = defineFixture({
  width: 720,
  store,
  setup: setup(),
  render: () => <Reply />,
  interact: settle
})

/** Pills wrap with the text in a narrow chat. */
export const narrow = defineFixture({
  width: 320,
  store,
  setup: setup(),
  render: () => <Reply />,
  interact: settle
})

/** With nothing readable the same pills keep their places, without a state. */
export const signedOut = defineFixture({
  width: 720,
  store,
  setup: setup(false),
  // Names no other fixture read: the page keeps its answers between fixtures.
  render: () => (
    <Reply content={REPLY.replaceAll('acme/', 'private/').replace(/item:/g, 'item:10')} />
  ),
  interact: settle
})

const card = (words: string) =>
  defineFixture({
    width: 720,
    store,
    setup: setup(),
    render: () => <Reply />,
    interact: hover(words)
  })

export const gitHubCard = card('the view-only change')
export const gitLabCard = card('the cache change')
export const agentCard = card('Fix the share dialog tests')
export const itemCard = card('the default link type')
export const botCard = card('Ask CoS')
