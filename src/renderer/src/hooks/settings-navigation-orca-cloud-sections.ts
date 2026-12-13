import {
  getOrcaCloudApiConsoleSearchEntries,
  getOrcaCloudBillingSearchEntries,
  getOrcaCloudEnvironmentsSearchEntries,
  getOrcaCloudLocalCommandsSearchEntries,
  getOrcaCloudMcpSearchEntries,
  getOrcaCloudPredictiveWakeSearchEntries,
  getOrcaCloudSkillsSearchEntries,
  getOrcaCloudSecretsSearchEntries,
  getOrcaCloudTeamAdminSearchEntries,
  getOrcaCloudWorkspacesSearchEntries
} from '@/components/settings/orca-cloud/orca-cloud-settings-search'
import { getCloudAgentSignInsSearchEntries } from '@/components/settings/agent-accounts/agent-accounts-search'
import {
  AGENT_ACCOUNTS_ORCA_CLOUD_PART,
  SKILLS_ORCA_CLOUD_PART
} from '@/components/settings/orca-cloud/orca-cloud-settings-anchors'
import { translate } from '@/i18n/i18n'
import { canChoosePlan } from '@/lib/orca-cloud/orca-cloud-team-role'
import type { Translate } from '@/i18n/use-translate'
import type {
  SettingsNavSection,
  SettingsNavTarget
} from '@/components/settings/navigation/settings-navigation-types'
import type { OrcaProfileAuthStatus } from '../../../shared/orca-profiles/orca-profiles'
import { Boxes, Cloud, CreditCard, KeySquare, LockKeyhole, SquareTerminal } from 'lucide-react'
import type { SettingsNavigationBuildOptions } from '../components/settings/navigation/settings-navigation-build-options'

/** One home for everything Orca Cloud; only builds with a control plane show it. */
export function buildOrcaCloudSettingsSections(
  { isWebClient, isOrcaCloudApiAvailable, isOrcaTeamAdmin }: SettingsNavigationBuildOptions,
  t: Translate = translate
): SettingsNavSection[] {
  if (isWebClient || !isOrcaCloudApiAvailable) {
    return []
  }
  const group = 'orca-cloud'
  return [
    {
      id: 'cloud-billing',
      title: t('auto.components.billing.title', 'Plan & billing'),
      description: t(
        'settings.orcaCloud.billing.description',
        'Your Orca Cloud plan, sandbox hours and payment.'
      ),
      icon: CreditCard,
      searchEntries: getOrcaCloudBillingSearchEntries(),
      group
    },
    // Team owners and admins only; members and personal accounts never see the entry. Team,
    // billing and admin (single sign-on, audit log) are managed in the web console, reached from
    // the Account page's "Team & admin" row; the desktop has no page for them.
    ...(isOrcaTeamAdmin
      ? [
          {
            id: 'cloud-workspaces',
            title: t('settings.teamWorkspaces.title', 'Cloud workspaces'),
            description: t(
              'settings.teamWorkspaces.description',
              'Every cloud workspace on your team. Only owners and admins can see this page.'
            ),
            icon: Cloud,
            searchEntries: getOrcaCloudWorkspacesSearchEntries(),
            group
          }
        ]
      : []),
    {
      id: 'cloud-secrets',
      title: t('cloudSecrets.title', 'Cloud secrets'),
      // Agents' model keys are listed with Agent API keys and sign-ins with Agent accounts; projects
      // on Orca Cloud set their own in Project › Secrets & environment.
      description: t(
        'cloudSecrets.descriptionVariables',
        'Variables for your cloud workspaces: yours, your team’s, and per project. Any code in a workspace can read them.'
      ),
      icon: LockKeyhole,
      searchEntries: getOrcaCloudSecretsSearchEntries(),
      group
    },
    {
      id: 'cloud-environments',
      title: t('settings.orcaCloud.environments.title', 'Cloud environments'),
      description: t(
        'cloudEnvironment.descriptionTeamSaved',
        'Your team’s repos and install script, built once into a saved environment so every cloud workspace starts with dependencies installed.'
      ),
      icon: Boxes,
      searchEntries: getOrcaCloudEnvironmentsSearchEntries(),
      group
    },
    {
      id: 'cloud-local-commands',
      title: t('localCommands.settings.title', 'Commands on this computer'),
      description: t(
        'localCommands.settings.description',
        'Let agents in your cloud workspaces ask to run a command on this computer. You approve each one.'
      ),
      icon: SquareTerminal,
      searchEntries: getOrcaCloudLocalCommandsSearchEntries(),
      group
    },
    // Orca API keys (for the Orca CLI and MCP clients, not agents' model keys) and connected apps are
    // managed in the web console: the page is one link row. Named so it isn't taken for Agent API keys.
    {
      id: 'cloud-api-keys',
      title: t('settings.cloudConsole.api.orcaKeysTitle', 'Orca API keys'),
      description: t(
        'settings.cloudConsole.api.navDescription',
        'Keys for the Orca CLI and MCP clients, and the apps connected to your account. Managed in your browser.'
      ),
      icon: KeySquare,
      searchEntries: getOrcaCloudApiConsoleSearchEntries(),
      group
    }
  ]
}

const ORCA_CLOUD_LEAD_IDS: readonly string[] = ['orca-account']

/**
 * One Skills page: Share skills (this computer's links) gains an Orca Cloud part, what this computer's
 * skills, agents and memory sync to cloud workspaces (it was Orca Cloud › Skills, agents & memory).
 */
function skillsPage(section: SettingsNavSection): SettingsNavSection {
  return {
    ...section,
    title: translate('settings.skills.oneTitle', 'Skills'),
    description: translate(
      'settings.skills.oneDescription',
      'Share skills with an unlisted link, and choose which of this computer’s skills reach your cloud workspaces.'
    ),
    searchEntries: [
      ...section.searchEntries,
      ...getOrcaCloudSkillsSearchEntries().map((entry) => ({
        ...entry,
        targetSectionId: SKILLS_ORCA_CLOUD_PART
      }))
    ]
  }
}

/** Where Plan & billing lives inside the combined Account + Billing page (scroll anchor). */
export const ACCOUNT_BILLING_PLAN_ANCHOR = 'orca-account-plan-billing'

/** The Account page's "Team & admin" row, which opens the web console (scroll anchor). */
export const ACCOUNT_TEAM_ADMIN_ANCHOR = 'orca-account-team-admin'

/**
 * In Orca Cloud builds the Orca account leads the one Orca Cloud group instead of sitting in
 * Set up. Agent accounts stays in AI capabilities, with parts for this computer, hosts and Orca
 * Cloud's own sign-ins (resolveCloudAgentSignInsTarget sends the old page's links there).
 * The account and Plan & billing are one page, "Account + Billing" (account on top). Billing's
 * search entries move onto it and land on its Plan & billing part. Searching for members, single
 * sign-on or the audit log lands on its "Team & admin" row, which opens the web console.
 */
export function gatherOrcaCloudSettingsGroup(
  sections: readonly SettingsNavSection[],
  { isWebClient, isOrcaCloudApiAvailable }: SettingsNavigationBuildOptions
): SettingsNavSection[] {
  if (isWebClient || !isOrcaCloudApiAvailable) {
    return [...sections]
  }
  const billing = sections.find((section) => section.id === 'cloud-billing')
  const billingEntries = (billing?.searchEntries ?? []).map((entry) => ({
    ...entry,
    targetSectionId: ACCOUNT_BILLING_PLAN_ANCHOR
  }))
  const teamAdminEntries = getOrcaCloudTeamAdminSearchEntries().map((entry) => ({
    ...entry,
    targetSectionId: ACCOUNT_TEAM_ADMIN_ANCHOR
  }))
  const leadIds = ORCA_CLOUD_LEAD_IDS
  const leads = leadIds
    .map((id) => sections.find((section) => section.id === id))
    .filter((section): section is SettingsNavSection => section !== undefined)
    .map((section) => ({
      ...section,
      group: 'orca-cloud' as const,
      title: translate('settings.accountBilling.title2', 'Account & billing'),
      // Matches the page's own description (settings-setup-workflow-section-renderers).
      description: translate(
        'settings.accountBilling.description',
        'Your Orca account, plan, sandbox hours and payment.'
      ),
      searchEntries: [
        ...section.searchEntries,
        ...billingEntries,
        ...teamAdminEntries,
        ...getOrcaCloudPredictiveWakeSearchEntries()
      ]
    }))
  // Orca Cloud's Claude and ChatGPT sign-ins are a part of Agent accounts (one page per resource).
  const cloudSignInEntries = getCloudAgentSignInsSearchEntries().map((entry) => ({
    ...entry,
    targetSectionId: AGENT_ACCOUNTS_ORCA_CLOUD_PART
  }))
  const rest = sections
    .filter((section) => !leadIds.includes(section.id) && section.id !== 'cloud-billing')
    // Orca Cloud's MCP servers are a part of Settings › MCP servers (one page, a scope on each item).
    .map((section) =>
      section.id === 'mcp-servers'
        ? {
            ...section,
            searchEntries: [...section.searchEntries, ...getOrcaCloudMcpSearchEntries()]
          }
        : section.id === 'accounts'
          ? { ...section, searchEntries: [...section.searchEntries, ...cloudSignInEntries] }
          : section.id === 'share-skills'
            ? skillsPage(section)
            : section
    )
  const firstCloud = rest.findIndex((section) => section.group === 'orca-cloud')
  const at = firstCloud === -1 ? rest.length : firstCloud
  return [...rest.slice(0, at), ...leads, ...rest.slice(at)]
}

/**
 * Signed in with billing turned on, as someone who can choose a plan (an owner or admin of the
 * active team, or a personal account): the combined page has a billing half. Team members don't
 * get it: the console refuses them Plan & billing.
 */
export function hasOrcaBillingAccount(state: {
  orcaProfileAuthStatus: OrcaProfileAuthStatus | null
}): boolean {
  const status = state.orcaProfileAuthStatus
  return (
    status?.state === 'connected' &&
    status.capabilities?.flags.billing === true &&
    canChoosePlan(status)
  )
}

/**
 * The combined page is "Account & billing", and just "Account" when there's no billing to
 * show (signed out, or an account without billing). Only the Orca Cloud group's account is renamed.
 */
export function labelAccountBilling(
  sections: SettingsNavSection[],
  hasBilling: boolean
): SettingsNavSection[] {
  if (hasBilling) {
    return sections
  }
  return sections.map((section) =>
    section.id === 'orca-account' && section.group === 'orca-cloud'
      ? {
          ...section,
          title: translate('settings.accountBilling.accountOnly', 'Account'),
          description: translate(
            'settings.accountBilling.accountOnlyDescription',
            'Your Orca account and what’s included with it.'
          )
        }
      : section
  )
}

/**
 * Old Plan & billing links (pane 'cloud-billing') open the combined page at its Plan & billing part.
 * Only when the combined page exists (desktop with Orca Cloud); otherwise the target is unchanged.
 */
export function resolveAccountBillingTarget<
  T extends { pane: SettingsNavTarget; sectionId?: string }
>(target: T, combined: boolean): T {
  if (!combined || target.pane !== 'cloud-billing') {
    return target
  }
  return {
    ...target,
    pane: 'orca-account',
    sectionId: target.sectionId ?? ACCOUNT_BILLING_PLAN_ANCHOR
  }
}

/**
 * Old links to Settings › Orca Cloud › Cloud agent sign-ins open its successor, Agent accounts'
 * Orca Cloud part. In every build: the old page is gone, and Agent accounts is always there.
 */
export function resolveCloudAgentSignInsTarget<
  T extends { pane: SettingsNavTarget; sectionId?: string }
>(target: T): T {
  return target.pane === 'cloud-agent-sign-ins'
    ? { ...target, pane: 'accounts', sectionId: AGENT_ACCOUNTS_ORCA_CLOUD_PART }
    : target
}

/** True for an Orca Cloud group page (team-level, so host-free): the cloud pages and the Orca account. */
export function isOrcaCloudSettingsSectionId(id: string | null | undefined): boolean {
  return typeof id === 'string' && (id.startsWith('cloud-') || ORCA_CLOUD_LEAD_IDS.includes(id))
}
