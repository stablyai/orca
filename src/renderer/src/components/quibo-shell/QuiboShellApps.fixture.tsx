import type { ComponentFixture } from '../../component-fixtures/component-fixture'
import type { GitHubWorkItem } from '../../../../shared/github/work-items/work-item-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { QuiboGithubRepositoryFacts } from '../../../../shared/quibo/github-repository-facts'
import type { QuiboSecretsReady } from '../../../../shared/quibo/organisation-secrets'
import { getProjectHostSetupProjectionFromState } from '@/store/projects/project-host-setup-selector'
import { workItemDetailsCache } from '../github-item-dialog/load-item-details/work-item-details-cache'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import {
  AGENT_STORE,
  AGENT_TICKETS,
  AT,
  agentSnapshot,
  HEALTH,
  ORG,
  shell,
  stubShell,
  waitFor
} from './quibo-shell.test-fixture'

const pullRequest = (number: number, item: Partial<GitHubWorkItem>): GitHubWorkItem => ({
  id: `pr:${number}`,
  type: 'pr',
  number,
  title: '',
  state: 'open',
  url: `https://github.com/acme/shop/pull/${number}`,
  labels: [],
  updatedAt: AT,
  author: 'sample-author',
  baseRefName: 'main',
  headSha: 'a41c9e2',
  reviewRequests: [],
  repoId: 'shop',
  ...item
})

const REVIEWER = { login: 'sample-reviewer', name: null, avatarUrl: 'data:,' }
const PULL_REQUESTS = [
  pullRequest(48, {
    title: 'Keep the cart when the checkout page reloads',
    branchName: 'quibo/ticket-101-00000101',
    reviewRequests: [REVIEWER]
  }),
  pullRequest(47, { title: 'Bump the date library', branchName: 'date-library', state: 'draft' }),
  pullRequest(45, { title: 'Show stock on hand', branchName: 'stock', state: 'merged' }),
  pullRequest(41, { title: 'Try a new search box', branchName: 'search-box', state: 'closed' })
]
const FILES = [
  { path: 'src/checkout/cart-storage.ts', additions: 48, deletions: 6 },
  { path: 'src/checkout/checkout-page.tsx', additions: 12, deletions: 30 }
].map((file) => ({ ...file, status: 'modified' as const, isBinary: false }))

const SECRETS: QuiboSecretsReady = {
  status: 'ready',
  canSeal: true,
  organisation: ['ERROR_TRACKER_DSN', 'MAIL_API_KEY', 'PACKAGE_REGISTRY_TOKEN'].map((name) => ({
    name,
    updatedAt: 1
  })),
  app: {
    staging: [
      { name: 'DATABASE_URL', updatedAt: 1 },
      { name: 'MAIL_API_KEY', updatedAt: 1 }
    ],
    production: [],
    overridden: ['MAIL_API_KEY'],
    addedNames: ['ERROR_TRACKER_DSN', 'PACKAGE_REGISTRY_TOKEN'],
    heldBack: [],
    sharing: 'given'
  },
  guarded: false,
  deliveryIncomplete: false
}
const DECLARED = ['DATABASE_URL', 'MAIL_API_KEY', 'ERROR_TRACKER_DSN', 'PACKAGE_REGISTRY_TOKEN']

type Answers = {
  guarded?: boolean
  sharing?: NonNullable<QuiboSecretsReady['app']>['sharing']
  items?: readonly GitHubWorkItem[]
  fails?: boolean
  onGitHub?: boolean
  gh?: { installed: boolean; authenticated: boolean }
  repo?: Partial<Repo>
  /** The checkout is a fork: Orca knows it by `upstream`, a busy repository of someone else. */
  fork?: boolean
}

const UPSTREAM: Repo['gitRemoteIdentity'] = {
  canonicalKey: 'github.com/upstream-sample/shop-kit',
  remoteName: 'upstream',
  remoteUrl: 'https://github.com/upstream-sample/shop-kit.git'
}
const forkFacts = ({ repository }: { repository: string }): QuiboGithubRepositoryFacts =>
  repository === 'acme/shop'
    ? {
        status: 'ready',
        description: 'The shop of Acme',
        openPullRequests: 2,
        reviewRequested: 1
      }
    : repository === 'upstream-sample/shop-kit'
      ? {
          status: 'ready',
          description: 'A shop kit for everyone',
          openPullRequests: 4321,
          reviewRequested: null
        }
      : { status: 'ready', description: null, openPullRequests: 0, reviewRequested: 0 }
const UPSTREAM_PULL_REQUESTS = [
  pullRequest(4321, {
    title: 'A pull request of the upstream repository',
    url: 'https://github.com/upstream-sample/shop-kit/pull/4321'
  })
]

function stubApp({
  items = PULL_REQUESTS,
  fails,
  onGitHub = true,
  gh,
  sharing = 'given',
  fork,
  guarded = false
}: Answers): () => void {
  const project = (name: string) => ({
    id: name,
    name,
    branch: null,
    liveSessions: 0,
    repo: { remote: `github.com/acme/${name}`, path: null }
  })
  const snapshot = {
    ...agentSnapshot(ORG, AGENT_TICKETS),
    unread: [],
    projects: [project('shop'), project('payments-api')]
  }
  return () => {
    stubShell(async () => [ORG], snapshot, HEALTH, {
      'quibo.listSecrets': {
        ...SECRETS,
        guarded,
        app: { ...SECRETS.app, sharing, heldBack: guarded ? ['PAYMENTS_API_KEY'] : [] }
      },
      ...(fork
        ? {
            'quibo.getGithubRepositoryFacts': forkFacts,
            'quibo.listOwnPullRequests': ({ repository }: { repository: string }) => ({
              status: 'ready',
              items: repository === 'github.com/acme/shop' ? items.slice(0, 2) : []
            })
          }
        : {})
    })()
    workItemDetailsCache.clear()
    const { gh: ghApi, preflight, hooks, projects } = window.api
    const source = onGitHub ? { owner: 'acme', repo: 'shop' } : null
    Object.assign(window.api, {
      gh: {
        ...ghApi,
        repoSlug: async () => source,
        listWorkItems: async ({ query = '' }: { query?: string }) => {
          if (fails) {
            throw new Error('Not in this fixture')
          }
          const shown = (fork ? UPSTREAM_PULL_REQUESTS : items).filter(({ state }) =>
            query.includes('is:merged')
              ? state === 'merged'
              : !query.includes('is:open') || state === 'open' || state === 'draft'
          )
          return { items: onGitHub ? shown : [], sources: { issues: source, prs: source } }
        },
        workItemDetails: async ({ number }: { number: number }) => ({
          item: items.find((item) => item.number === number),
          body: 'Keeps the cart in the session.',
          comments: [],
          headSha: 'a41c9e2',
          baseSha: '31ff0a8',
          checks: [{ name: 'Tests', status: 'completed', conclusion: 'success', url: null }],
          files: FILES,
          participants: []
        })
      },
      preflight: {
        ...preflight,
        check: async () => ({
          git: { installed: true },
          gh: gh ?? { installed: true, authenticated: true }
        })
      },
      hooks: {
        ...hooks,
        check: async () => ({ status: 'ok', hasHooks: false, hooks: null, mayNeedUpdate: false })
      },
      projects: {
        ...projects,
        listSecretBindings: async () =>
          DECLARED.map((name) => ({ name, kind: 'host-vault', updatedAt: 1 })),
        checkSecretsReadiness: async () => ({ ready: true, entries: [], protectionGap: null })
      }
    })
  }
}

const click = async (selector: string): Promise<void> => (await waitFor(selector)).click()
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const filter = (index: number) => async (): Promise<void> =>
  click(`[data-testid="quibo-apps-view"] [data-slot="toggle-group-item"]:nth-child(${index})`)

function appShell(
  answers: Answers,
  then?: () => Promise<void>,
  app = 'shop',
  width = 1100
): ComponentFixture {
  const repos = [
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the shell reads only these fields
    {
      id: 'shop',
      path: '/work/shop',
      displayName: 'shop',
      ...(answers.fork ? { gitRemoteIdentity: UPSTREAM } : {}),
      ...answers.repo
    } as Repo
  ]
  const { projects, setups } = getProjectHostSetupProjectionFromState({ repos })
  const secretDeclarations = DECLARED.map((name) => ({ name, required: true }))
  const base = shell(
    async () => [ORG],
    async () => {
      await click('[data-testid="quibo-nav-apps"]')
      await click(`[data-quibo-app="${app}"]`)
      await wait(250)
      await then?.()
      await wait(250)
    },
    width,
    {
      ...AGENT_STORE,
      repos,
      projects: projects.map((project) => ({ ...project, config: { secretDeclarations } })),
      projectHostSetups: setups
    }
  )
  return {
    ...base,
    setup: stubApp(answers),
    render: () => <ConfirmationDialogProvider>{base.render()}</ConfirmationDialogProvider>
  }
}

const expand = (): Promise<void> => click('[data-quibo-pull-request="48"]')
const EXPANDED = '[data-quibo-pull-request="48"][data-state="open"]'
const openTab = async (): Promise<void> => {
  const tab = await waitFor('[data-testid="quibo-apps-view"] [role="tab"]:nth-child(2)')
  tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
}

export const pullRequests = appShell({}, expand)
/** A fork shows its own pull requests and facts, never the upstream repository's. */
export const pullRequestsFork = appShell({ fork: true }, expand)
export const appsFork = appShell({ fork: true }, () => click('[data-quibo-app-back]'))
export const pullRequestsAll = appShell({}, filter(1))
export const pullRequestsReview = appShell({}, filter(3))
export const pullRequestsNarrow = appShell({}, expand, 'shop', 640)
export const pullRequestsEmpty = appShell({ items: [] })
export const pullRequestTicket = appShell({}, async () => {
  await expand()
  await waitFor(EXPANDED)
  await click('[data-testid="quibo-apps-view"] [data-quibo-open-ticket]')
})
export const pullRequestDiff = appShell({}, async () => {
  await expand()
  await waitFor(EXPANDED)
  await click('[data-testid="quibo-apps-view"] [data-quibo-review-diff]')
  await waitFor('[data-testid="quibo-app-review"]')
  await wait(600)
})
export const signedOut = appShell({ fails: true, gh: { installed: true, authenticated: false } })
export const unread = appShell({ fails: true })
export const notGitHub = appShell({ onGitHub: false })
export const plainFolder = appShell({ repo: { kind: 'folder' } })
export const notAdded = appShell({}, undefined, 'payments-api')
export const secrets = appShell({}, openTab)
const openStaging = async (): Promise<void> => {
  await openTab()
  await click('[data-testid="quibo-secrets-staging"]')
}
export const secretsStaging = appShell({}, openStaging)
export const secretsStagingNarrow = appShell({}, openStaging, 'shop', 640)
export const secretsProduction = appShell({}, async () => {
  await openTab()
  await click('[data-testid="quibo-secrets-production"]')
})
export const secretsGuarded = appShell({ guarded: true }, openTab)
export const secretsNotGiven = appShell({ sharing: 'several-organisations' }, openTab)
export const secretsNarrow = appShell({}, openTab, 'shop', 640)
