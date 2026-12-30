import type { AgentModelCatalogReadParams } from '../../agent-model-catalog/agent-model-catalog-service-contract'
import type { AgentSessionModelCatalogResult } from '../../../../shared/agent-session/agent-session-wire'
import { ULTRACODE_EFFORT } from '#shared/native-chat/input/session-options/native-chat-effort-levels'
import { decodeStructuredAgentSessionOptionValue } from '../../../../shared/agent-session/options/selection/structured-agent-session-option-codec'
import { finishedListingIds } from '../../../../shared/agent-session/options/model-catalog/structured-agent-session-listing-verified-ids'
import { savedEffectiveEffort } from '../../../../shared/agent-session/options/reconciliation/structured-agent-session-effective-effort'
import { savedEffectiveServiceTier } from '../../../../shared/agent-session/options/reconciliation/structured-agent-session-effective-tier'
import { savedEffectiveCyberAccessProgram } from '../../../../shared/agent-session/options/reconciliation/structured-agent-session-effective-cyber-access-program'
import {
  independentAgentModelCatalog,
  unpickedFastModeIsOff
} from '../../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { AGENT_MODEL_CATALOG_PICKER_WAIT_MS } from '../../agent-model-catalog/agent-model-catalog-listing-waiters'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import { agentSessionProviderHandleChainHead } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  structuredAgentSessionOptionModels,
  type StructuredAgentSessionRestingOptions as RestingOptions
} from './structured-agent-session-option-models'

/** What the asking client takes: whether it reads an answer that names no model. */
export type StructuredAgentSessionOptionsReader = { readsWithoutModel: boolean; deadline?: number }

/** A same-build caller in this process reads as the RPC gate treats one: it takes no model. */
export const IN_PROCESS_OPTIONS_READER: StructuredAgentSessionOptionsReader = {
  readsWithoutModel: true
}

export async function readStructuredAgentSessionOptionsAtRest(
  deps: Pick<
    StructuredAgentSessionHostDeps,
    'store' | 'agents' | 'modelCatalog' | 'launchArgsSetEffort'
  >,
  sessionId: string,
  reader: StructuredAgentSessionOptionsReader,
  scope: Pick<AgentModelCatalogReadParams, 'records' | 'operation'>
): Promise<RestingOptions> {
  const record = deps.store.getConversation(sessionId)
  if (!record) {
    throw new Error('agent_session_identity_required')
  }
  const deadline = reader.readsWithoutModel
    ? undefined
    : (reader.deadline ?? Date.now() + AGENT_MODEL_CATALOG_PICKER_WAIT_MS)
  const rules = deps.agents.definition(record.provider)?.restingOptions ?? null
  const readCatalog = async (
    inSessionWorkspace: boolean
  ): Promise<AgentSessionModelCatalogResult> =>
    (await deps.modelCatalog
      ?.read({
        ...scope,
        agent: record.provider,
        sessionId,
        savedOnly: true,
        ...(!reader.readsWithoutModel ? { legacyOptionsDisplay: true as const } : {}),
        ...(inSessionWorkspace ? { inSessionWorkspace: true as const } : {})
      })
      .catch(() => null)) ?? { origin: 'unknown' }
  if (!reader.readsWithoutModel) {
    await deps.modelCatalog?.read({
      ...scope,
      agent: record.provider,
      sessionId,
      deadline,
      inSessionWorkspace: true,
      waitForListing: true,
      legacyOptionsDisplay: true
    })
    await deps.modelCatalog?.prepareSaved?.({
      ...scope,
      agent: record.provider,
      sessionId,
      deadline,
      inSessionWorkspace: true,
      legacyOptionsDisplay: true
    })
  }
  const stored = record.options ?? {}
  // The chat's own folder decides its default, as its first frame did.
  const scoped = await readCatalog(true)
  const folderDefault =
    scoped.origin === 'unknown' ? undefined : scoped.models.find((entry) => entry.isDefault)
  // Where the folder names none, a client that needs a model keeps the account default it got before.
  // Claude and Codex already read the account's listing here; naming none means the project's
  // settings pick the model, so the account's default would name the wrong one.
  const catalog =
    stored.model === undefined &&
    !folderDefault &&
    scoped.origin !== 'unknown' &&
    !reader.readsWithoutModel &&
    !independentAgentModelCatalog(record.provider)
      ? (await deps.modelCatalog?.prepareSaved?.({
          ...scope,
          agent: record.provider,
          sessionId,
          deadline,
          legacyOptionsDisplay: true
        }),
        await readCatalog(false))
      : scoped
  // With no catalog for the account, the list a running child of this agent falls back to.
  const listed = catalog.origin === 'unknown' ? (rules?.fallbackModels() ?? null) : catalog.models
  const saved = rules?.listedSelection?.(stored, listed ?? []) ?? stored
  const models =
    catalog.origin === 'unknown' && saved.model === undefined
      ? (listed ?? []).map((row) => ({ ...row, isDefault: false }))
      : (listed ?? [])
  const proof = independentAgentModelCatalog(record.provider)
    ? await deps.modelCatalog
        ?.read({
          ...scope,
          agent: record.provider,
          sessionId,
          savedOnly: true,
          verifiedOnly: true,
          inSessionWorkspace: true
        })
        .catch(() => null)
    : catalog
  const listedModelIds = proof ? finishedListingIds(proof) : undefined
  const fastMode =
    saved.fastMode === undefined
      ? unpickedFastModeIsOff(record.provider) && rules?.acceptsKey('fastMode')
        ? false
        : null
      : decodeStructuredAgentSessionOptionValue('fastMode', saved.fastMode)
  const ultracode =
    saved.ultracode === undefined
      ? rules?.acceptsKey('ultracode')
        ? saved.effort === ULTRACODE_EFFORT
        : null
      : decodeStructuredAgentSessionOptionValue('ultracode', saved.ultracode)
  // An unknown model is one the client already treats as unconfirmed. Only a real listing names the
  // account's default; a built-in list's default is a guess, so with none the client keeps its own.
  const model =
    saved.model ??
    (catalog.origin === 'unknown' ? undefined : models.find((entry) => entry.isDefault)?.id)
  // A chat that ran resumes on the model its cursor names; with no saved level, that level is shown,
  // not sent, or the one a model saved since switches to. Only saved effort is input; model
  // recommendations remain catalog context.
  const recorded =
    saved.effort === undefined
      ? rules?.recordedModel?.(
          agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle.resumeCursor
        )
      : undefined
  const ran = recorded ? rules?.listedSelection?.({ model: recorded }, listed ?? []) : null
  const switched =
    ran && saved.model ? listed?.find((entry) => entry.id === saved.model) : undefined
  const picked = savedEffectiveEffort({ model, effort: saved.effort }, record.provider, {
    inventory: catalog,
    listedModelIds
  })
  // A default never stands in over a level the launch arguments set.
  const standIn =
    record.provider === 'codex' &&
    picked.standIn &&
    !(await deps.launchArgsSetEffort?.(record.provider).catch(() => true))
      ? picked.standIn
      : undefined
  const effort =
    picked.effort ??
    standIn ??
    (ran && ran.model === model
      ? ran.effort
      : recorded && switched
        ? rules?.switchedEffort?.(recorded, switched)
        : undefined)
  const defaulted = (['model', 'effort'] as const).filter(
    (key) => saved[key] === undefined && Boolean(key === 'model' ? model : effort)
  )
  // The tier the chat's own model runs; the record keeps the saved one for a model that offers it.
  const serviceTier = savedEffectiveServiceTier(saved, models)
  const cyberAccessProgram = savedEffectiveCyberAccessProgram(
    { ...saved, ...(model ? { model } : {}) },
    models
  )
  return {
    inventory: catalog,
    fallback: catalog.origin === 'unknown' ? models : [],
    models: listed
      ? structuredAgentSessionOptionModels(record.provider, models, model, (row) => row)
      : [],
    ...(catalog.origin !== 'unknown' && catalog.fastModeSupport
      ? { fastModeSupport: catalog.fastModeSupport }
      : {}),
    ...(listedModelIds ? { listedModelIds } : {}),
    current: {
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(typeof ultracode === 'boolean' ? { ultracode } : {}),
      ...(typeof fastMode === 'boolean' ? { fastMode } : {}),
      ...(serviceTier ? { serviceTier } : {}),
      ...(cyberAccessProgram ? { cyberAccessProgram } : {}),
      defaulted
    }
  }
}
