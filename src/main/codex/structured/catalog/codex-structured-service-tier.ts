import { isCodexFastId } from '#shared/agent-session/options/reconciliation/structured-agent-session-effective-tier'
import {
  normalizeCodexMessageOptions,
  type CodexMessageCompilerInputs
} from '../../../../shared/agent-session/options/codex-message-compiler'
import type {
  AgentSessionFastModeSupport,
  AgentSessionOptionChoice
} from '../../../../shared/agent-session/agent-session-wire'
import { agentSessionEffortLevels } from '../../../../shared/agent-session/options/model-catalog/agent-session-effort-levels'
import type { AgentSessionModelOption } from '../../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { readRecord } from '../../app-server/codex-item-field-readers'
import type { CodexOpenedThread } from '../threads/codex-structured-thread-open'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import {
  codexAcquireCatalogListing,
  codexSessionCapabilities
} from './codex-structured-catalog-entry'
import { isFastServiceTier } from '../../../../shared/agent-session/options/model-catalog/structured-agent-session-discovered-model'

export const CODEX_DEFAULT_SERVICE_TIER = 'default'

/** The tier a thread opened with; one that names none reads the user's configured default. */
export async function openedCodexServiceTier(
  opened: Pick<CodexOpenedThread, 'serviceTier'>,
  readConfigured: () => Promise<{ serviceTier?: string | null } | null>
): Promise<string | undefined> {
  if (opened.serviceTier !== undefined) {
    return opened.serviceTier ?? CODEX_DEFAULT_SERVICE_TIER
  }
  const configured = await readConfigured()
  return configured ? (configured.serviceTier ?? CODEX_DEFAULT_SERVICE_TIER) : undefined
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

export function readCodexServiceTiers(
  row: Record<string, unknown>
): AgentSessionOptionChoice[] | undefined {
  const modern = Array.isArray(row.serviceTiers) ? row.serviceTiers : []
  if (modern.length > 0) {
    return modern.flatMap((value) => {
      const tier = readRecord(value)
      const id = text(tier.id)
      const name = text(tier.name)
      const description = text(tier.description)
      return id && name ? [{ value: id, label: name, ...(description ? { description } : {}) }] : []
    })
  }
  // Older catalogs list bare ids instead, sometimes beside an empty `serviceTiers`.
  if (Array.isArray(row.additionalSpeedTiers) && row.additionalSpeedTiers.length > 0) {
    return row.additionalSpeedTiers.flatMap((value) => {
      const id = text(value)
      return id ? [{ value: id, label: isCodexFastId(id) ? 'Fast' : id }] : []
    })
  }
  return Array.isArray(row.serviceTiers) || Array.isArray(row.additionalSpeedTiers) ? [] : undefined
}

export function codexFastServiceTier(
  model: Pick<AgentSessionModelOption, 'serviceTiers'> | undefined
): string | undefined {
  return model?.serviceTiers?.find(isFastServiceTier)?.value
}

/** Nonstandard tiers other than Fast have no legacy toggle value. */
export function codexFastModeOfServiceTier(
  tier: string | undefined,
  model: Pick<AgentSessionModelOption, 'serviceTiers'> | undefined
): boolean | undefined {
  if (tier === undefined) {
    return undefined
  }
  if (tier === CODEX_DEFAULT_SERVICE_TIER) {
    return false
  }
  return tier === codexFastServiceTier(model) ? true : undefined
}

export function codexFastModeSupport(
  models: readonly AgentSessionModelOption[]
): AgentSessionFastModeSupport | undefined {
  if (models.some((model) => model.supportsFastMode === true)) {
    return { supported: true }
  }
  return models.length > 0 && models.every((model) => model.supportsFastMode === false)
    ? { supported: false, reason: 'model-not-supported' }
    : undefined
}

export function reportedCodexThreadOptions(
  opened: CodexOpenedThread
): CodexSession['reportedOptions'] {
  return {
    reportedPermissionMode: opened.reportedPermissionMode,
    ...(opened.model ? { model: opened.model } : {}),
    ...(opened.effort ? { effort: opened.effort } : {}),
    ...('serviceTier' in opened
      ? { serviceTier: opened.serviceTier ?? null, serviceTierKnown: true as const }
      : {})
  }
}

/** A turn's options: an unoffered tier or effort runs as one the model has; the chat's saved pick is kept. */
export function codexTurnRequestOptions(
  session: Parameters<typeof codexSessionCapabilities>[0],
  supplied: Readonly<Record<string, string>> = Object.fromEntries(session.options)
): Record<string, string> {
  return normalizeCodexMessageOptions(captureCodexMessageCompilerInputs(session), supplied)
}

export function projectCodexSessionOptions(
  session: CodexSession | undefined,
  options: Readonly<Record<string, string>>
) {
  if (!session || session.ended || session.connection.closed) {
    return undefined
  }
  const selected = { ...session, options: new Map(Object.entries(options)) }
  return {
    models: codexSessionCapabilities(selected).models,
    options: codexTurnRequestOptions(selected)
  }
}

/** Capture only the immutable capability fields consumed by the message compiler. */
export function captureCodexMessageCompilerInputs(
  session: Parameters<typeof codexSessionCapabilities>[0] &
    Partial<Pick<CodexSession, 'appliedTurnInputOptions' | 'nativeDefaults'>>,
  kickoffModels?: readonly AgentSessionModelOption[]
): CodexMessageCompilerInputs {
  const capabilities = codexSessionCapabilities(session)
  const models: readonly AgentSessionModelOption[] =
    kickoffModels?.length && !codexAcquireCatalogListing(session.catalogAccess)?.models.length
      ? kickoffModels.map(({ id, label, isDefault, efforts, effortsKnown, defaultEffort }) => ({
          id,
          label,
          isDefault,
          efforts,
          effortsKnown,
          defaultEffort
        }))
      : capabilities.models
  const configured = session.nativeDefaults?.serviceTier
  const defaults: Record<string, string> = {}
  for (const key of [
    'model',
    'effort',
    'personality',
    'serviceTier',
    'interactionMode',
    'fastMode'
  ]) {
    const value = session.options.get(key)
    if (value !== undefined) {
      defaults[key] = value
    }
  }
  return {
    active: { ...session.appliedTurnOptions },
    activeInput: { ...session.appliedTurnInputOptions },
    defaults,
    models: models.map((model) => {
      const efforts = agentSessionEffortLevels(model)
      return {
        id: model.id,
        ...(model.serviceTiers === undefined
          ? {}
          : { serviceTiers: model.serviceTiers.map((tier) => tier.value) }),
        ...(codexFastServiceTier(model) === undefined
          ? {}
          : { fastServiceTier: codexFastServiceTier(model) }),
        ...(efforts ? { efforts: [...efforts] } : {}),
        ...(model.defaultEffort ? { defaultEffort: model.defaultEffort } : {})
      }
    }),
    listedServiceTiers: [...capabilities.listedServiceTiers],
    reportedServiceTier:
      session.reportedOptions?.serviceTier ?? (isCodexFastId(configured) ? undefined : configured)
  }
}
