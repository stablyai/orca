import type { NotionConnectionStatus } from '../../../../shared/notion/notion-types'
import type { QuiboGithubRepositories } from '../../../../shared/quibo/github-repositories'
import type { ClaudeRateLimitAccountsState } from '../../../../shared/agent-accounts/managed-account-types'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { ComponentFixture } from '../../component-fixtures/component-fixture'
import {
  AGENT_STORE,
  FACTORY_SETTINGS,
  ORG,
  pairedStore,
  shell,
  SNAPSHOT,
  stubShell,
  waitFor
} from './quibo-shell.test-fixture'
import type { QuiboOnboardingProgress } from './quibo-onboarding-progress'

const BIRCH = {
  ...ORG,
  id: 'birch-studio',
  stableId: 'org-b2',
  name: 'Birch Studio',
  initials: 'BS'
}
const HERE = { name: BIRCH.name, computerId: 'local' }

const REPOSITORIES: QuiboGithubRepositories = {
  status: 'ready',
  repositories: ['shop', 'warehouse', 'docs-site', 'mobile-app', 'design-tokens', 'billing'].map(
    (name, index) => ({
      fullName: `birch-studio/${name}`,
      cloneUrl: `https://github.com/birch-studio/${name}.git`,
      isPrivate: index % 2 === 0
    })
  ),
  hasMore: false
}
const ACCOUNT: ClaudeRateLimitAccountsState = {
  accounts: [
    {
      id: 'account-1',
      email: 'ada@example.com',
      authMethod: 'subscription-oauth',
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    }
  ],
  activeAccountId: 'account-1'
}
const SIGNED_OUT: ClaudeRateLimitAccountsState = {
  accounts: [],
  activeAccountId: null,
  systemDefaultNeedsSignIn: 'missing'
}

function wizard({
  progress = null,
  orgs = [],
  claude = ACCOUNT,
  signedIn = true,
  notion = { connected: false, workspace: null, scope: 'own' },
  repositories = REPOSITORIES,
  store = { settings: getDefaultSettings('/home/fixture') },
  width = 1100,
  interact = async () => {}
}: {
  progress?: QuiboOnboardingProgress | null
  orgs?: (typeof BIRCH)[]
  claude?: ClaudeRateLimitAccountsState
  signedIn?: boolean
  notion?: NotionConnectionStatus
  repositories?: QuiboGithubRepositories
  store?: ComponentFixture['store']
  width?: number
  interact?: () => Promise<void>
}): ComponentFixture {
  const listOrgs = async () => orgs
  return {
    ...shell(
      listOrgs,
      async () => {
        if (progress && orgs.length > 0) {
          const add = await waitFor('[data-quibo-org-rail] [aria-haspopup="menu"]')
          add.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
          ;(await waitFor('[role="menuitem"]')).click()
        }
        await waitFor('[data-testid="quibo-onboarding"]')
        await interact()
        await new Promise((resolve) => setTimeout(resolve, 250))
      },
      width,
      {
        ...store,
        preflightStatus: {
          git: { installed: true },
          gh: { installed: true, authenticated: signedIn }
        },
        refreshPreflightStatus: async () => {}
      }
    ),
    setup: () => {
      stubShell(
        listOrgs,
        { ...SNAPSHOT, org: BIRCH },
        undefined,
        {
          'quibo.listGithubRepositories': repositories,
          'notion.status': notion,
          'notion.getTaskMappings': { default: null, repos: {} },
          'notion.listDataSources': {
            ok: true,
            dataSources: [{ id: 'ds-1', name: 'Sample board' }],
            truncated: false
          }
        },
        FACTORY_SETTINGS
      )()
      window.localStorage.setItem('quibo.onboarding', JSON.stringify({ seen: false, progress }))
      const { claudeAccounts, codexAccounts } = window.api
      Object.assign(window.api, {
        claudeAccounts: { ...claudeAccounts, list: async () => claude },
        codexAccounts: {
          ...codexAccounts,
          list: async () => ({ accounts: [], activeAccountId: null })
        }
      })
    }
  }
}

function type(id: string, value: string): void {
  const input = document.getElementById(id)
  if (!(input instanceof HTMLInputElement)) {
    throw new Error(`No field ${id}`)
  }
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

export const welcome = wizard({})

export const claudeSignedIn = wizard({ progress: { step: 'claude', org: null } })

export const claudeSignedOut = wizard({
  progress: { step: 'claude', org: null },
  claude: SIGNED_OUT
})

export const claudeUnknown = wizard({
  progress: { step: 'claude', org: null },
  claude: { accounts: [], activeAccountId: null }
})

export const organisation = wizard({ progress: { step: 'organisation', org: null } })

export const organisationNarrow = wizard({
  progress: { step: 'organisation', org: null },
  width: 480
})

export const organisationJoin = wizard({
  progress: { step: 'organisation', org: null },
  store: pairedStore(false),
  interact: async () => {
    const tabs = document.querySelectorAll<HTMLElement>(
      '[data-testid="quibo-onboarding"] [role="radio"]'
    )
    tabs[1]?.click()
  }
})

export const organisationTokenPasted = wizard({
  progress: { step: 'organisation', org: null },
  interact: async () => {
    type('quibo-organisation-name', 'Birch Studio')
    type('quibo-organisation-engineUrl', 'http://127.0.0.1:7002')
    type('quibo-organisation-engineTokenFile', 'invented-token-value')
    await new Promise((resolve) => setTimeout(resolve, 50))
    ;(await waitFor('[data-testid="quibo-organisation-form"] [type="submit"]')).click()
    ;(await waitFor('[data-testid="quibo-organisation-form"] [role="alert"]')).scrollIntoView()
  }
})

export const organisationConnected = wizard({
  progress: { step: 'organisation', org: HERE },
  orgs: [BIRCH]
})

export const organisationOffline = wizard({
  progress: { step: 'organisation', org: HERE },
  orgs: [{ ...BIRCH, online: false }]
})

export const code = wizard({ progress: { step: 'code', org: HERE }, orgs: [BIRCH] })

export const codeSignedOut = wizard({
  progress: { step: 'code', org: null },
  signedIn: false
})

export const codeUnavailable = wizard({
  progress: { step: 'code', org: null },
  repositories: { status: 'unavailable' }
})

export const tickets = wizard({ progress: { step: 'tickets', org: HERE }, orgs: [BIRCH] })

/** The connection from before organisations had their own stays free for the other one. */
export const ticketsSharedConnection = wizard({
  progress: { step: 'tickets', org: HERE },
  orgs: [BIRCH],
  notion: {
    connected: true,
    workspace: { botId: 'bot-1', botName: null, workspaceName: 'Acme HQ' },
    scope: 'shared',
    candidates: [
      { id: 'org-a1', name: 'Acme Robotics' },
      { id: 'org-b2', name: 'Birch Studio' }
    ]
  }
})

export const ticketsWithoutOrganisation = wizard({ progress: { step: 'tickets', org: null } })

export const doneNothing = wizard({
  progress: { step: 'done', org: null },
  claude: SIGNED_OUT
})

export const done = wizard({
  progress: { step: 'done', org: HERE },
  orgs: [BIRCH],
  store: AGENT_STORE,
  notion: {
    connected: true,
    workspace: { botId: 'bot-2', botName: null, workspaceName: 'Birch HQ' },
    scope: 'own'
  }
})
