import { Bot } from 'lucide-react'
import type { SettingsNavSection } from '@/components/settings/navigation/settings-navigation-types'
import type { OrcaProfileAuthStatus } from '../../../shared/orca-profiles/orca-profiles'
import { describe, expect, it } from 'vitest'
import { buildSetupSettingsSections } from '../components/settings/navigation/settings-navigation-capability-sections'
import type { SettingsNavigationBuildOptions } from '../components/settings/navigation/settings-navigation-build-options'
import {
  buildOrcaCloudSettingsSections,
  gatherOrcaCloudSettingsGroup,
  resolveAccountBillingTarget,
  resolveCloudAgentSignInsTarget,
  labelAccountBilling,
  hasOrcaBillingAccount,
  ACCOUNT_BILLING_PLAN_ANCHOR,
  ACCOUNT_DEVELOPER_ACCESS_ANCHOR,
  ACCOUNT_TEAM_ADMIN_ANCHOR
} from './settings-navigation-orca-cloud-sections'
import {
  AGENT_ACCOUNTS_ORCA_CLOUD_PART,
  SKILLS_ORCA_CLOUD_PART
} from '../components/settings/orca-cloud/orca-cloud-settings-anchors'

function options(patch: Partial<SettingsNavigationBuildOptions>): SettingsNavigationBuildOptions {
  return {
    isMac: true,
    isWindows: false,
    isLocalWindowsHost: false,
    isWindowsTerminalHost: false,
    isWebClient: false,
    botsEnabled: false,
    bots: [],
    hostQueuesMessages: false,
    managedBrowserCreationEnabled: true,
    mobileEmulatorCreationEnabled: true,
    showWorkspaceCardLayout: false,
    worktreeCardStyleInSettings: false,
    floatingWorkspaceInSettings: false,
    floatingWorkspaceShortcutsActive: false,
    optInOnlyExperiments: { agentDashboard: false },
    isDev: false,
    isLinearConnected: false,
    isOrcaCloudApiAvailable: true,
    repos: [],
    ...patch
  }
}

describe('Orca Cloud settings group', () => {
  it('holds every Orca Cloud pane, in order, when the build has a control plane', () => {
    const sections = buildOrcaCloudSettingsSections(options({}))
    expect(sections.map((section) => section.id)).toEqual([
      'cloud-billing',
      'cloud-secrets',
      'cloud-environments'
    ])
    // Routines are managed in the web console: no section, no search.
    expect(
      sections
        .flatMap((section) => section.searchEntries ?? [])
        .some((e) => /routine/i.test(e.title))
    ).toBe(false)
    expect(new Set(sections.map((section) => section.group))).toEqual(new Set(['orca-cloud']))
  })

  it('adds Workspaces for a team owner or admin only; team and admin have no page', () => {
    const ids = (patch: Parameters<typeof options>[0]) =>
      buildOrcaCloudSettingsSections(options(patch)).map((section) => section.id)
    // The team's workspace list is an admin management view, never a member page.
    expect(ids({})).not.toContain('cloud-workspaces')
    expect(ids({ isOrcaTeamAdmin: false })).not.toContain('cloud-workspaces')
    const admin = ids({ isOrcaTeamAdmin: true })
    expect(admin.slice(0, 3)).toEqual(['cloud-billing', 'cloud-workspaces', 'cloud-secrets'])
    // Team, Enterprise and the audit log are managed in the web console (Account › Team & admin).
    for (const patch of [{}, { isOrcaTeamAdmin: true }]) {
      expect(ids(patch)).not.toContain('cloud-team')
      expect(ids(patch)).not.toContain('cloud-enterprise')
    }
    const keywords = (id: string) =>
      buildOrcaCloudSettingsSections(options({ isOrcaTeamAdmin: true }))
        .find((entry) => entry.id === id)!
        .searchEntries.flatMap((entry) => entry.keywords ?? [])
    expect(keywords('cloud-workspaces')).toContain('cloud workspaces')
    // Never without a control plane, whatever the role.
    expect(ids({ isOrcaTeamAdmin: true, isOrcaCloudApiAvailable: false })).toEqual([])
  })

  it('is absent without a control plane and on the web client', () => {
    expect(buildOrcaCloudSettingsSections(options({ isOrcaCloudApiAvailable: false }))).toEqual([])
    expect(buildOrcaCloudSettingsSections(options({ isWebClient: true }))).toEqual([])
  })

  it('finds Orca API keys on the Account page as Developer access, not a page of their own', () => {
    expect(buildOrcaCloudSettingsSections(options({})).map((section) => section.id)).not.toContain(
      'cloud-api-keys'
    )
    const account = gatherOrcaCloudSettingsGroup(
      buildSetupSettingsSections(options({})),
      options({})
    ).find((section) => section.id === 'orca-account')
    const access = account?.searchEntries.filter(
      (entry) => entry.targetSectionId === ACCOUNT_DEVELOPER_ACCESS_ANCHOR
    )
    expect(access?.map((entry) => entry.title)).toEqual(['Developer access'])
    expect(access?.[0]?.keywords).toEqual(
      expect.arrayContaining(['api key', 'token', 'mcp', 'cli'])
    )
    // Old links to the page land on the row.
    expect(resolveAccountBillingTarget({ pane: 'cloud-api-keys' }, true)).toEqual({
      pane: 'orca-account',
      sectionId: ACCOUNT_DEVELOPER_ACCESS_ANCHOR
    })
  })

  it('finds waking workspaces early on Account & billing', () => {
    const account = gatherOrcaCloudSettingsGroup(
      buildSetupSettingsSections(options({})),
      options({})
    ).find((section) => section.id === 'orca-account')
    expect(account?.searchEntries.map((entry) => entry.title)).toContain(
      'Wake sleeping workspaces early'
    )
  })

  it('leaves Set Up with the account, and describes it by what it now holds', () => {
    const setup = buildSetupSettingsSections(options({}))
    expect(setup.some((section) => section.id.startsWith('cloud-'))).toBe(false)
    expect(setup.find((section) => section.id === 'orca-account')?.description).toBe(
      'The Orca account you’re signed in with.'
    )
    const gathered = gatherOrcaCloudSettingsGroup(setup, options({}))
    expect(gathered.find((section) => section.id === 'orca-account')?.description).toBe(
      'Your Orca account, plan, sandbox hours and payment.'
    )
    const local = buildSetupSettingsSections(options({ isOrcaCloudApiAvailable: false }))
    expect(local.find((section) => section.id === 'orca-account')?.description).not.toMatch(
      /Orca Cloud/
    )
  })
})

describe('one Orca Cloud group', () => {
  const nav = (id: string, group: SettingsNavSection['group']): SettingsNavSection => ({
    id,
    title: id,
    description: '',
    icon: Bot,
    searchEntries: [],
    group
  })

  const all = [
    nav('agents', 'capabilities'),
    nav('accounts', 'capabilities'),
    nav('orca-account', 'setup'),
    nav('general', 'setup'),
    nav('cloud-billing', 'orca-cloud'),
    nav('cloud-secrets', 'orca-cloud'),
    nav('automations', 'workflows')
  ]

  it('leads the Orca Cloud group with Account + Billing; Agent accounts stays in AI capabilities', () => {
    const out = gatherOrcaCloudSettingsGroup(all, options({}))
    expect(out.map((section) => `${section.group}:${section.id}`)).toEqual([
      'capabilities:agents',
      'capabilities:accounts',
      'setup:general',
      'orca-cloud:orca-account',
      'orca-cloud:cloud-secrets',
      'workflows:automations'
    ])
    expect(out.find((section) => section.id === 'orca-account')?.title).toBe('Account & billing')
  })

  it('moves Plan & billing search onto Account + Billing, landing on its billing part', () => {
    const withEntries = all.map((section) =>
      section.id === 'cloud-billing'
        ? { ...section, searchEntries: [{ title: 'Plan & billing', keywords: ['invoice'] }] }
        : section.id === 'orca-account'
          ? { ...section, searchEntries: [{ title: 'Orca account' }] }
          : section
    )
    const account = gatherOrcaCloudSettingsGroup(withEntries, options({})).find(
      (section) => section.id === 'orca-account'
    )
    expect(account?.searchEntries.slice(0, 2)).toEqual([
      { title: 'Orca account' },
      {
        title: 'Plan & billing',
        keywords: ['invoice'],
        targetSectionId: ACCOUNT_BILLING_PLAN_ANCHOR
      }
    ])
  })

  it("finds members, single sign-on and the audit log on the Account page's Team & admin row", () => {
    const account = gatherOrcaCloudSettingsGroup(all, options({})).find(
      (section) => section.id === 'orca-account'
    )
    const teamAdmin = account?.searchEntries.filter(
      (entry) => entry.targetSectionId === ACCOUNT_TEAM_ADMIN_ANCHOR
    )
    expect(teamAdmin?.map((entry) => entry.title)).toEqual(['Team & admin'])
    expect(teamAdmin?.[0]?.keywords).toEqual(
      expect.arrayContaining(['members', 'sso', 'audit log', 'enterprise'])
    )
  })

  it('is "Account" with no billing to show, and leaves the upstream account alone', () => {
    const gathered = gatherOrcaCloudSettingsGroup(all, options({}))
    const label = (sections: SettingsNavSection[]) =>
      sections.find((section) => section.id === 'orca-account')?.title
    expect(label(labelAccountBilling(gathered, true))).toBe('Account & billing')
    expect(label(labelAccountBilling(gathered, false))).toBe('Account')
    // Without Orca Cloud the account stays in Set Up with its own title.
    expect(label(labelAccountBilling(all, false))).toBe('orca-account')
  })

  it('has billing only when signed in with the billing capability, as an owner or admin', () => {
    const connected = (billing: boolean, role = 'Owner'): OrcaProfileAuthStatus => ({
      activeProfileId: 'p',
      configured: true,
      state: 'connected',
      persistence: 'encrypted',
      cloud: { cloudProfileId: 'c', userId: 'u', email: 'e', activeOrgId: 'org-1', linkedAt: 0 },
      organizations: [{ orgId: 'org-1', name: 'Eval', role }],
      capabilities: { flags: { billing }, refreshedAt: 0 }
    })
    expect(hasOrcaBillingAccount({ orcaProfileAuthStatus: connected(true) })).toBe(true)
    expect(hasOrcaBillingAccount({ orcaProfileAuthStatus: connected(true, 'admin') })).toBe(true)
    // Members: the console refuses them Plan & billing, so the page has no billing half.
    expect(hasOrcaBillingAccount({ orcaProfileAuthStatus: connected(true, 'Member') })).toBe(false)
    expect(hasOrcaBillingAccount({ orcaProfileAuthStatus: connected(false) })).toBe(false)
    expect(hasOrcaBillingAccount({ orcaProfileAuthStatus: null })).toBe(false)
  })

  it('sends old Plan & billing links to Account + Billing at its billing part', () => {
    expect(resolveAccountBillingTarget({ pane: 'cloud-billing' }, true)).toEqual({
      pane: 'orca-account',
      sectionId: ACCOUNT_BILLING_PLAN_ANCHOR
    })
    expect(resolveAccountBillingTarget({ pane: 'cloud-billing' }, false)).toEqual({
      pane: 'cloud-billing'
    })
    expect(resolveAccountBillingTarget({ pane: 'cloud-secrets' }, true)).toEqual({
      pane: 'cloud-secrets'
    })
  })

  it('sends old Cloud agent sign-ins links to Agent accounts › Orca Cloud', () => {
    const part = { pane: 'accounts', sectionId: AGENT_ACCOUNTS_ORCA_CLOUD_PART }
    expect(resolveCloudAgentSignInsTarget({ pane: 'cloud-agent-sign-ins' })).toEqual(part)
    // Agent accounts' own anchors, the part's legacy ones included, stay where they are.
    for (const sectionId of ['orca-cloud', 'accounts-orca-cloud', 'accounts-hosts']) {
      expect(resolveCloudAgentSignInsTarget({ pane: 'accounts', sectionId })).toEqual({
        pane: 'accounts',
        sectionId
      })
    }
  })

  it('finds Claude and ChatGPT sign-ins on Agent accounts, landing on its Orca Cloud part', () => {
    expect(buildOrcaCloudSettingsSections(options({})).map((section) => section.id)).not.toContain(
      'cloud-agent-sign-ins'
    )
    const accounts = gatherOrcaCloudSettingsGroup(all, options({})).find(
      (section) => section.id === 'accounts'
    )
    const cloud = accounts?.searchEntries.filter(
      (entry) => entry.targetSectionId === AGENT_ACCOUNTS_ORCA_CLOUD_PART
    )
    expect(cloud?.flatMap((entry) => entry.keywords ?? [])).toEqual(
      expect.arrayContaining(['subscription', 'chatgpt', 'setup-token', 'renew', 'agent accounts'])
    )
  })

  it('makes Share skills the one Skills page, finding the Orca Cloud sync on its part', () => {
    expect(buildOrcaCloudSettingsSections(options({})).map((section) => section.id)).not.toContain(
      'cloud-skills'
    )
    const skills = gatherOrcaCloudSettingsGroup(
      [...all, nav('share-skills', 'workflows')],
      options({})
    ).find((section) => section.id === 'share-skills')
    expect(skills?.title).toBe('Skills')
    expect(skills?.group).toBe('workflows')
    expect(
      skills?.searchEntries.some((entry) => entry.targetSectionId === SKILLS_ORCA_CLOUD_PART)
    ).toBe(true)
  })

  it('finds Orca Cloud MCP servers on Settings › MCP servers, which has no Orca Cloud twin', () => {
    expect(buildOrcaCloudSettingsSections(options({})).map((section) => section.id)).not.toContain(
      'cloud-mcp'
    )
    const out = gatherOrcaCloudSettingsGroup(
      [...all, nav('mcp-servers', 'capabilities')],
      options({})
    )
    const mcp = out.find((section) => section.id === 'mcp-servers')
    expect(mcp?.group).toBe('capabilities')
    expect(mcp?.searchEntries.flatMap((entry) => entry.keywords ?? [])).toEqual(
      expect.arrayContaining(['mcp', 'cloud'])
    )
  })

  it('leaves the upstream grouping alone without Orca Cloud', () => {
    expect(gatherOrcaCloudSettingsGroup(all, options({ isOrcaCloudApiAvailable: false }))).toEqual(
      all
    )
    expect(gatherOrcaCloudSettingsGroup(all, options({ isWebClient: true }))).toEqual(all)
  })
})

describe('isOrcaCloudSettingsSectionId', () => {
  it('is true only for the Orca Cloud group pages', async () => {
    const { isOrcaCloudSettingsSectionId } =
      await import('./settings-navigation-orca-cloud-sections')
    expect(isOrcaCloudSettingsSectionId('cloud-billing')).toBe(true)
    expect(isOrcaCloudSettingsSectionId('cloud-secrets')).toBe(true)
    expect(isOrcaCloudSettingsSectionId('orca-account')).toBe(true)
    expect(isOrcaCloudSettingsSectionId('general')).toBe(false)
    expect(isOrcaCloudSettingsSectionId('terminal')).toBe(false)
    expect(isOrcaCloudSettingsSectionId(null)).toBe(false)
  })
})
