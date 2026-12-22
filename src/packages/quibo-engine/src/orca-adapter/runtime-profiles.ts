import type { OrcaAdapter } from './adapter'
import type { OrcaProfileCloudStatus } from './cloud-guard'
import { OrgAutomationEngine, type OrgAutomationRule } from './org-automations'
import {
  bootstrapOrgProfiles,
  DEFAULT_ORG_PROFILES,
  type OrgProfileDefinition
} from './profile-bootstrap'
import { createDefaultOrgQuotaPolicy, OrgUsageQuotaManager } from './usage-quota'

export type RuntimeActivationMode = 'active' | 'watch-only'

export type OrgRuntimeProfileConfig = {
  readonly mode: RuntimeActivationMode
  readonly profile: OrgProfileDefinition
  readonly runAgentsEnabled: boolean
  readonly notionWritesEnabled: boolean
  readonly slackMirrorEnabled: boolean
  readonly enginePort: number
}

export const QB_PERSONAL_RUNTIME_CONFIG: OrgRuntimeProfileConfig = {
  mode: 'active',
  profile: DEFAULT_ORG_PROFILES[1],
  runAgentsEnabled: true,
  notionWritesEnabled: false,
  slackMirrorEnabled: false,
  enginePort: 7741
}

export const LH_PROD_WATCH_ONLY_CONFIG: OrgRuntimeProfileConfig = {
  mode: 'watch-only',
  profile: DEFAULT_ORG_PROFILES[0],
  runAgentsEnabled: false,
  notionWritesEnabled: false,
  slackMirrorEnabled: false,
  enginePort: 7742
}

export type CreateOrgRuntimeOptions = {
  readonly config: OrgRuntimeProfileConfig
  readonly adapter: OrcaAdapter
  readonly getProfileCloudStatus: (
    profileId: string
  ) => Promise<OrcaProfileCloudStatus> | OrcaProfileCloudStatus
  readonly initialRules?: readonly OrgAutomationRule[]
}

export type ConfiguredOrgRuntime = {
  readonly config: OrgRuntimeProfileConfig
  readonly quotaManager: OrgUsageQuotaManager
  readonly automationEngine: OrgAutomationEngine
}

/**
 * Bootstraps a single org runtime profile with the zero-Orca-Cloud guard enforced.
 * In watch-only mode (lh-prod), all registered automation rules are forced into dryRun=true
 * and runAgentsEnabled must remain false.
 */
export async function createConfiguredOrgRuntime(
  options: CreateOrgRuntimeOptions
): Promise<ConfiguredOrgRuntime> {
  const { config, adapter, getProfileCloudStatus } = options

  if (config.mode === 'watch-only' && config.runAgentsEnabled) {
    throw new Error(
      `Watch-only profile "${config.profile.profileId}" cannot enable runAgentsEnabled`
    )
  }

  await bootstrapOrgProfiles({
    profiles: [config.profile],
    getProfileCloudStatus
  })

  const quotaManager = new OrgUsageQuotaManager({
    adapter,
    policies: [createDefaultOrgQuotaPolicy(config.profile.orgId)]
  })
  const automationEngine = new OrgAutomationEngine({ adapter, quotaManager })

  for (const rule of options.initialRules ?? []) {
    if (rule.orgId !== config.profile.orgId) {
      continue
    }
    automationEngine.registerRule({
      ...rule,
      dryRun: config.mode === 'watch-only' ? true : rule.dryRun
    })
  }

  return {
    config,
    quotaManager,
    automationEngine
  }
}
