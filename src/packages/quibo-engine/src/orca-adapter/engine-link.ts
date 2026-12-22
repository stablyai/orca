import { EngineError } from '../contracts/errors'
import type { OrcaBridgeService, OrcaBridgeStatus, OrcaQuotaReport } from '../contracts/orca'
import type { EngineContext } from '../contracts/context'
import { createOrcaAdapter, type OrcaAdapter } from './adapter'
import type { OrcaProfileCloudStatus } from './cloud-guard'
import {
  actorToOrcaCaller,
  defaultProfileCloudStatus,
  resolveOrcadLinkConfig,
  type OrcadLinkProfileConfig
} from './engine-link-config'
import { createLocalSocketOrcaTransport } from './local-socket-transport'
import { OrgProfileRegistry } from './profile-registry'
import { createWebSocketOrcaTransport } from './transport'
import { OrcaAdapterError, type OrcaAuditEntry, type OrcaRpcTransport } from './types'
import {
  OrgUsageQuotaManager,
  createDefaultOrgQuotaPolicy,
  normalizeAccountSnapshots,
  type OrgTaskKind
} from './usage-quota'

export { actorToOrcaCaller, resolveOrcadLinkConfig, type OrcadLinkProfileConfig }

export type CreateOrcaBridgeOverrides = {
  readonly config?: OrcadLinkProfileConfig | null
  readonly transport?: OrcaRpcTransport
  readonly env?: Record<string, string | undefined>
  readonly getProfileCloudStatus?: (
    profileId: string
  ) => Promise<OrcaProfileCloudStatus> | OrcaProfileCloudStatus
  readonly onAudit?: (entry: OrcaAuditEntry) => void
}

function mapAdapterError(error: unknown): never {
  if (error instanceof EngineError) {
    throw error
  }
  if (error instanceof OrcaAdapterError) {
    switch (error.code) {
      case 'FORBIDDEN_CROSS_ORG':
      case 'FORBIDDEN_ROLE':
      case 'SIGNED_APPROVAL_REQUIRED':
      case 'ORCA_CLOUD_FORBIDDEN':
        throw new EngineError('forbidden', error.message)
      case 'ORG_NOT_MAPPED':
      case 'PROFILE_CONFLICT':
        throw new EngineError('invalid', error.message)
      case 'TRANSPORT_ERROR':
        throw new EngineError('offline', error.message)
    }
  }
  throw error
}

/**
 * Connects quibo-engine to its configured per-org orcad instance through the #398 OrcaAdapter.
 */
export function createOrcaBridgeService(
  context: Pick<EngineContext, 'config' | 'clock'>,
  overrides: CreateOrcaBridgeOverrides = {}
): OrcaBridgeService {
  const env = overrides.env ?? process.env
  const linkConfig =
    overrides.config !== undefined
      ? overrides.config
      : resolveOrcadLinkConfig(context.config.options, env)

  let cachedAdapter: OrcaAdapter | null = null
  let cachedQuotaManager: OrgUsageQuotaManager | null = null

  function requireEnabled(): OrcadLinkProfileConfig {
    if (!linkConfig || !linkConfig.enabled) {
      throw new EngineError(
        'invalid',
        'Orca daemon link is disabled. Set QUIBO_ORCAD_LINK_ENABLED=1 or options.orcadLink.enabled=true.'
      )
    }
    return linkConfig
  }

  function requireWritable(cfg: OrcadLinkProfileConfig, action: string): void {
    if (cfg.mode === 'watch-only') {
      throw new EngineError(
        'forbidden',
        `Profile "${cfg.profileId}" is in watch-only (read-only) mode; "${action}" is blocked.`
      )
    }
  }

  function getRuntime(): {
    cfg: OrcadLinkProfileConfig
    adapter: OrcaAdapter
    quota: OrgUsageQuotaManager
  } {
    const cfg = requireEnabled()
    if (!cachedAdapter || !cachedQuotaManager) {
      const registry = new OrgProfileRegistry([
        {
          orgId: cfg.orgId,
          profileId: cfg.profileId,
          endpoint: cfg.endpoint,
          maxWorkers: cfg.maxWorkers
        }
      ])
      const transport =
        overrides.transport ??
        (cfg.transport === 'websocket'
          ? createWebSocketOrcaTransport({
              endpointForProfile: () => cfg.endpoint,
              tokenForProfile: () => cfg.token,
              timeoutMs: cfg.timeoutMs
            })
          : createLocalSocketOrcaTransport({
              userDataPathForProfile: () => cfg.userDataPath,
              expectedEndpointForProfile: () => cfg.endpoint,
              timeoutMs: cfg.timeoutMs
            }))

      cachedAdapter = createOrcaAdapter({
        registry,
        transport,
        now: () => context.clock.now(),
        getProfileCloudStatus: overrides.getProfileCloudStatus ?? defaultProfileCloudStatus(env),
        onAudit: overrides.onAudit
      })

      cachedQuotaManager = new OrgUsageQuotaManager({
        adapter: cachedAdapter,
        policies: [createDefaultOrgQuotaPolicy(cfg.orgId)],
        autoSwitchAccounts: cfg.mode === 'active',
        now: () => context.clock.now()
      })
    }
    return { cfg, adapter: cachedAdapter, quota: cachedQuotaManager }
  }

  return {
    async status(_actor): Promise<OrcaBridgeStatus> {
      if (!linkConfig || !linkConfig.enabled) {
        return {
          enabled: false,
          orgId: null,
          profileId: null,
          endpoint: null,
          mode: null,
          readOnly: true,
          cloudDisabled: env.ORCA_CLOUD_DISABLED !== '0'
        }
      }
      return {
        enabled: true,
        orgId: linkConfig.orgId,
        profileId: linkConfig.profileId,
        endpoint: linkConfig.endpoint,
        mode: linkConfig.mode,
        readOnly: linkConfig.mode === 'watch-only',
        cloudDisabled: env.ORCA_CLOUD_DISABLED !== '0'
      }
    },

    async listBots(actor): Promise<unknown[]> {
      const { cfg, adapter } = getRuntime()
      try {
        return await adapter.listBots(actorToOrcaCaller(actor, cfg.orgId), cfg.orgId)
      } catch (error) {
        mapAdapterError(error)
      }
    },

    async createBot(actor, input): Promise<unknown> {
      const { cfg, adapter } = getRuntime()
      requireWritable(cfg, 'createBot')
      try {
        return await adapter.createBot(actorToOrcaCaller(actor, cfg.orgId), cfg.orgId, input)
      } catch (error) {
        mapAdapterError(error)
      }
    },

    async deleteBot(actor, botId): Promise<unknown> {
      const { cfg, adapter } = getRuntime()
      requireWritable(cfg, 'deleteBot')
      try {
        return await adapter.deleteBot(actorToOrcaCaller(actor, cfg.orgId), cfg.orgId, botId)
      } catch (error) {
        mapAdapterError(error)
      }
    },

    async listAutomations(actor): Promise<unknown[]> {
      const { cfg, adapter } = getRuntime()
      try {
        return await adapter.listAutomations(actorToOrcaCaller(actor, cfg.orgId), cfg.orgId)
      } catch (error) {
        mapAdapterError(error)
      }
    },

    async createAutomation(actor, input): Promise<unknown> {
      const { cfg, adapter } = getRuntime()
      requireWritable(cfg, 'createAutomation')
      try {
        return await adapter.createAutomation(actorToOrcaCaller(actor, cfg.orgId), cfg.orgId, input)
      } catch (error) {
        mapAdapterError(error)
      }
    },

    async deleteAutomation(actor, id): Promise<unknown> {
      const { cfg, adapter } = getRuntime()
      requireWritable(cfg, 'deleteAutomation')
      try {
        return await adapter.deleteAutomation(actorToOrcaCaller(actor, cfg.orgId), cfg.orgId, id)
      } catch (error) {
        mapAdapterError(error)
      }
    },

    async readQuota(actor, taskKind: OrgTaskKind = 'ticket'): Promise<OrcaQuotaReport> {
      const { cfg, adapter, quota } = getRuntime()
      const caller = actorToOrcaCaller(actor, cfg.orgId)
      try {
        const rawAccounts = await adapter.listAccounts(caller, cfg.orgId)
        const accounts = normalizeAccountSnapshots(rawAccounts)
        const evaluation = await quota.evaluate(caller, cfg.orgId, taskKind)
        return {
          orgId: cfg.orgId,
          profileId: cfg.profileId,
          evaluation,
          accounts,
          policy: quota.getPolicy(cfg.orgId)
        }
      } catch (error) {
        mapAdapterError(error)
      }
    }
  }
}
