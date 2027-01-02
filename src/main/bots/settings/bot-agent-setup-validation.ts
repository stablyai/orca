import { isBotAgent, type Bot, type BotAgent } from '#shared/bot-types'
import { unknownBotAgentRefusal } from '#shared/bots/core/bot-agents'
import { botFailure, botFailureEnglish } from '#shared/bots/core/bot-failure-copy'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import * as bo from '../../telemetry/bot-outcomes'
import {
  mergeBotAgentSetup,
  sameBotAgentSetup,
  type BotAgentSetup
} from '#shared/bots/settings/bot-agent-setup'
import {
  BotLaunchSchema,
  botLaunchFromChoices,
  type BotLaunch
} from '#shared/bots/chats/bot-launch'
import type { BotUpdateParams } from '#shared/rpc-contract/bots-params'
import type { AgentSessionModelCatalogResult } from '#shared/agent-session/agent-session-wire'
import { optionCatalogAgent } from '#shared/agent-session/options/option-catalog-agent'
import { finishedListingIds } from '#shared/agent-session/options/model-catalog/structured-agent-session-listing-verified-ids'
import { keptSetupCatalog } from '#shared/agent-launch/picker/agent-launch-kept-setup-catalog'
import { getAgentSessionOptionLaunchCatalog } from '#shared/agent-session/options/agent-session-option-catalog'
import { piModelOptionIdRefusal } from '#shared/agent-session/options/catalog-providers/agent-session-option-catalog-pi'
import { readAgentSessionUnavailable } from '#shared/agent-session/failures/agent-session-availability'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import {
  hostBotAgentChoices,
  type HostBotAgentChoices
} from '../../runtime/rpc/methods/bots/roster/agent-choices'
import { InvalidArgumentError } from '../../runtime/rpc/core'
import {
  isAgentRpcCaller,
  type RpcCallerIdentity
} from '../../runtime/rpc/callers/rpc-caller-identity'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { botHomeFolder } from '../workspaces/bot-home'
import {
  reconcileCarriedOptions,
  validateBotLaunch,
  type CatalogContext
} from './bot-agent-setup-catalog-rules'

function invalid(message: string): never {
  throw new InvalidArgumentError(message)
}

const setupOf = ({ agent, launch }: Pick<Bot, 'agent' | 'launch'>): BotAgentSetup =>
  launch ? { agent, launch } : { agent }

function isModelDiscoveryUnavailable(agent: string): boolean {
  const spec = acpLaunchSpecFor(agent)
  if (!spec) {
    return false
  }
  const { hostBackend: hb } = spec
  return [spec, ...(hb ? [hb.spec, ...(hb.otherSpecs ?? [])] : [])].every(
    (entry) => entry.modelDiscovery.kind === 'unavailable'
  )
}

const UNAVAILABLE_REASONS: Readonly<Record<string, string>> = {
  'not-installed': 'is not installed on this host',
  'too-old': 'CLI on this host is too old for bot chats',
  windows: 'is not supported for bot chats on Windows',
  'check-failed': 'availability could not be verified on this host'
}

function assertAgentRunnable(
  agent: BotAgent,
  choices: HostBotAgentChoices,
  allowInstallFirst: boolean
): void {
  const canUse = (id: BotAgent) =>
    choices.agents.includes(id) &&
    (choices.unavailable[id] === undefined ||
      (allowInstallFirst && choices.unavailable[id] === 'not-installed'))
  if (canUse(agent)) {
    return
  }
  const reason = choices.unavailable[agent]
  const runnable = choices.agents.filter(canUse)
  if (reason === 'off') {
    const failure = runnable.length
      ? botFailure('agentDisabledWithAlternatives', { agent, agents: runnable.join(', ') })
      : botFailure('agentDisabledNoAlternatives', { agent })
    throw new InvalidArgumentError(botFailureEnglish(failure), { botFailure: failure })
  }
  const note = runnable.length
    ? `Available agents on this host: ${runnable.join(', ')}.`
    : 'No runnable bot agents are currently available on this host.'
  invalid(
    `Bot agent "${agent}" ${UNAVAILABLE_REASONS[reason ?? ''] ?? 'cannot run bot chats on this host'}. ${note}`
  )
}

function describeCatalogFailure(
  agent: BotAgent,
  catalog: AgentSessionModelCatalogResult,
  cliHints: boolean
): string {
  const reset = cliHints ? 'use --model default to reset' : 'reset the model to default'
  if (catalog.waitExpired) {
    return `Timed out waiting for ${agent} to list available models on this host. Try again, or ${reset}.`
  }
  const reason = readAgentSessionUnavailable(catalog.unavailable)?.reason
  const detail =
    (reason &&
      {
        cliMissing: `the ${agent} CLI is missing on this host`,
        agentCommandNotRunnable: `the configured ${agent} command cannot run on this host`,
        notSignedIn: `the ${agent} account is signed out on this host`
      }[reason]) ||
    (catalog.listingInProgress
      ? 'model discovery is still in progress on this host. Try again'
      : `the host could not load its model catalog. Check that ${agent} is signed in and working, or ${reset}`)
  return `Could not verify models for ${agent}: ${detail}.`
}

async function loadCatalogContext(
  runtime: OrcaRuntimeService,
  agent: BotAgent,
  workspacePath: string,
  opts: {
    cliHints: boolean
    selectedModel?: string
    preservedModel?: string
    onStage?: (s: bo.BotAgentSwitchStageEvent) => void
  }
): Promise<CatalogContext> {
  const catalogAgent = optionCatalogAgent(agent)
  const service = await runtime.parts.chatHost.structuredAgentModelCatalog()
  const raw: AgentSessionModelCatalogResult = service
    ? await service.read({
        agent: catalogAgent,
        waitForListing: true,
        workspacePath,
        progress: false,
        ...(opts.selectedModel ? { selectedModel: opts.selectedModel } : {})
      })
    : { origin: 'unknown' }
  const verifiedIds =
    raw.origin !== 'unknown' && !raw.waitExpired ? finishedListingIds(raw) : undefined
  const staticCatalog = verifiedIds?.length
    ? undefined
    : getAgentSessionOptionLaunchCatalog(catalogAgent)
  const useRaw = !opts.cliHints && raw.origin !== 'unknown' && raw.models.length > 0
  if (raw.origin !== 'unknown' && (verifiedIds?.length || useRaw)) {
    const filtered = keptSetupCatalog(catalogAgent, raw)
    if (filtered.origin !== 'unknown') {
      const idSet = verifiedIds?.length ? new Set(verifiedIds) : null
      return {
        kind: 'live',
        catalogAgent,
        fastModeSupported: filtered.fastModeSupport?.supported !== false,
        verifiedModels: idSet ? filtered.models.filter((r) => idSet.has(r.id)) : filtered.models,
        ...(!idSet && staticCatalog?.models.length ? { fallback: staticCatalog } : {}),
        ...(!idSet && opts.preservedModel ? { preservedModel: opts.preservedModel } : {})
      }
    }
  }
  const noDiscovery = isModelDiscoveryUnavailable(catalogAgent)
  if (noDiscovery || !opts.cliHints) {
    return staticCatalog?.models.length
      ? {
          kind: 'static',
          catalogAgent,
          staticCatalog,
          ...(!noDiscovery && opts.preservedModel ? { preservedModel: opts.preservedModel } : {})
        }
      : { kind: 'uncatalogued', catalogAgent }
  }
  const u = readAgentSessionUnavailable(raw.unavailable)?.reason
  opts.onStage?.({ kind: 'failed', reason: bo.catalogSwitchFailureReason(raw.waitExpired, u) })
  invalid(describeCatalogFailure(agent, raw, opts.cliHints))
}

function finalizeSetup(agent: BotAgent, launch: BotLaunch | undefined, validateLaunch: boolean) {
  if (launch && !BotLaunchSchema.safeParse(launch).success) {
    invalid('Invalid launch choice')
  }
  const piRefusal =
    validateLaunch && agent === 'pi' && launch?.model ? piModelOptionIdRefusal(launch.model) : ''
  if (piRefusal) {
    invalid(piRefusal)
  }
  return { agent, launch, validateLaunch }
}

function computeNextSetup(
  current: Pick<Bot, 'agent' | 'launch'>,
  updates: Pick<BotUpdateParams['updates'], 'setupEdit' | 'agent' | 'launch'>,
  ctx: CatalogContext | null
) {
  if (updates.setupEdit) {
    const edit = updates.setupEdit
    const merged = mergeBotAgentSetup(setupOf(current), edit, {
      reconcileModelOptions: ctx ? (a, m, c) => reconcileCarriedOptions(a, m, c, ctx) : undefined
    })
    if (!merged.ok) {
      invalid('Invalid launch choice.')
    }
    const { agent = current.agent, launch } = merged.setup
    const check =
      launch !== undefined && (typeof edit.model === 'string' || typeof edit.effort === 'string')
    return finalizeSetup(agent, launch, check)
  }
  const agent = updates.agent ?? current.agent
  if (updates.launch === null || updates.launch === undefined) {
    const keep = updates.launch === undefined && agent === current.agent
    return { agent, launch: keep ? current.launch : undefined, validateLaunch: false }
  }
  if (updates.launch.options && 'model' in updates.launch.options) {
    invalid('Launch options cannot contain nested "model"; set model at the top level.')
  }
  let launch = botLaunchFromChoices(updates.launch)
  if (
    (updates.launch.model !== undefined && launch?.model !== updates.launch.model) ||
    Object.entries(updates.launch.options ?? {}).some(([k, v]) => launch?.options?.[k] !== v)
  ) {
    invalid('Invalid launch choice')
  }
  const prev = current.launch?.options
  if (
    ctx &&
    agent === current.agent &&
    launch?.model &&
    launch.model !== current.launch?.model &&
    launch.options &&
    prev
  ) {
    const entries = Object.entries(launch.options)
    const carried = Object.fromEntries(entries.filter(([k, v]) => prev[k] === v))
    if (Object.keys(carried).length) {
      const explicit = Object.fromEntries(entries.filter(([k, v]) => prev[k] !== v))
      launch = botLaunchFromChoices({
        model: launch.model,
        options: { ...reconcileCarriedOptions(agent, launch.model, carried, ctx), ...explicit }
      })
    }
  }
  return finalizeSetup(agent, launch, launch !== undefined)
}

/** Validates per-chat `--agent`/`--model`/`--effort` overrides for `--chat new` without mutating the bot. */
export async function resolveBotNewChatSetupOverride(
  runtime: OrcaRuntimeService,
  bot: Bot,
  override: { agent?: string; model?: string; effort?: string }
): Promise<BotAgentSetup> {
  const { agent: rawAgent, model: rawModel, effort: rawEffort } = override
  if (rawAgent !== undefined && !isBotAgent(rawAgent)) {
    const custom = runtime.parts.host.requireStore().getSettings().customAcpAgents ?? []
    invalid(unknownBotAgentRefusal(rawAgent, custom) ?? `Unknown bot agent "${String(rawAgent)}".`)
  }
  const setupEdit: BotUpdateParams['updates']['setupEdit'] = {
    ...(rawAgent !== undefined ? { agent: rawAgent } : {}),
    ...(rawModel !== undefined
      ? { model: rawModel.toLowerCase() === 'default' ? null : rawModel }
      : {}),
    ...(rawEffort !== undefined
      ? { effort: rawEffort.toLowerCase() === 'default' ? null : rawEffort }
      : {})
  }
  const isCli = true
  const boundHome = botHomeFolder(bot)
  const tentative = computeNextSetup(bot, { setupEdit }, null)
  const agentSwitch = tentative.agent !== bot.agent
  if (agentSwitch || rawAgent !== undefined) {
    assertAgentRunnable(tentative.agent, await hostBotAgentChoices(runtime), !isCli)
  }
  let ctx: CatalogContext | null = null
  if (tentative.validateLaunch) {
    const defaultModel = isTuiAgent(tentative.agent)
      ? runtime.parts.host
          .requireStore()
          .getSettings()
          .agentLaunchChoices?.[tentative.agent]?.model?.trim() || undefined
      : undefined
    ctx = await loadCatalogContext(runtime, tentative.agent, boundHome, {
      cliHints: isCli,
      selectedModel: tentative.launch?.model ?? defaultModel,
      preservedModel: !agentSwitch ? bot.launch?.model : undefined
    })
    const checked = computeNextSetup(bot, { setupEdit }, ctx)
    if (checked.launch) {
      validateBotLaunch(
        checked.agent,
        checked.launch,
        ctx,
        runtime.parts.host.requireStore().getSettings(),
        isCli
      )
    }
    return checked.launch
      ? { agent: checked.agent, launch: checked.launch }
      : { agent: checked.agent }
  }
  return tentative.launch
    ? { agent: tentative.agent, launch: tentative.launch }
    : { agent: tentative.agent }
}

/** Runs host-side eligibility/catalog checks outside BotController's lock, then resolves inside the lock. */
export async function prepareBotAgentSetupUpdate(
  runtime: OrcaRuntimeService,
  botId: string,
  updates: Pick<BotUpdateParams['updates'], 'setupEdit' | 'agent' | 'launch'>,
  caller?: RpcCallerIdentity,
  onStage?: (stage: bo.BotAgentSwitchStageEvent) => void
) {
  const fail = (ok: boolean, reason: bo.BotAgentSwitchFailure) =>
    ok ? onStage?.({ kind: 'failed', reason }) : undefined
  const reqAgent = updates.setupEdit?.agent ?? updates.agent
  const snapshot = runtime.parts.bots.records.list().find((entry) => entry.id === botId)
  if (!snapshot) {
    fail(reqAgent !== undefined, 'bot_not_found')
    throw new Error('bot_not_found')
  }
  const isCli = updates.setupEdit !== undefined || isAgentRpcCaller(caller)
  const boundHome = botHomeFolder(snapshot)
  const boundSetup = setupOf(snapshot)
  if (reqAgent !== undefined && reqAgent !== snapshot.agent) {
    onStage?.({ kind: 'requested' })
  }
  const tentative = computeNextSetup(snapshot, updates, null)
  const agentSwitch = tentative.agent !== snapshot.agent
  if (agentSwitch) {
    try {
      assertAgentRunnable(tentative.agent, await hostBotAgentChoices(runtime), !isCli)
    } catch (e) {
      fail(true, 'agent_unavailable')
      throw e
    }
  }
  let ctx: CatalogContext | null = null
  const validate = (agent: BotAgent, launch: BotLaunch) =>
    ctx &&
    validateBotLaunch(agent, launch, ctx, runtime.parts.host.requireStore().getSettings(), isCli)
  if (
    (agentSwitch || !sameBotAgentSetup(boundSetup, setupOf(tentative))) &&
    tentative.validateLaunch
  ) {
    const defaultModel = isTuiAgent(tentative.agent)
      ? runtime.parts.host
          .requireStore()
          .getSettings()
          .agentLaunchChoices?.[tentative.agent]?.model?.trim() || undefined
      : undefined
    ctx = await loadCatalogContext(runtime, tentative.agent, boundHome, {
      cliHints: isCli,
      selectedModel: tentative.launch?.model ?? defaultModel,
      preservedModel: !agentSwitch ? snapshot.launch?.model : undefined,
      onStage: agentSwitch ? onStage : undefined
    }).catch((e) => (fail(agentSwitch, 'catalog_unavailable'), Promise.reject(e)))
    const checked = computeNextSetup(snapshot, updates, ctx)
    if (checked.launch) {
      validate(checked.agent, checked.launch)
    }
  }
  const failConc = (m: string): never => (fail(agentSwitch, 'concurrent_edit'), invalid(m))
  return {
    resolve: (current: Bot): { agent?: BotAgent; launch?: BotLaunch | null } | null => {
      if (current.agent !== snapshot.agent || botHomeFolder(current) !== boundHome) {
        failConc('Bot agent or home folder changed concurrently; retry your update.')
      }
      const currentSetup = setupOf(current)
      const resolved = computeNextSetup(current, updates, ctx)
      if (resolved.validateLaunch && !ctx && !sameBotAgentSetup(boundSetup, currentSetup)) {
        failConc('Bot launch settings changed concurrently; retry your update.')
      }
      if (resolved.validateLaunch && resolved.launch) {
        validate(resolved.agent, resolved.launch)
      }
      return sameBotAgentSetup(currentSetup, setupOf(resolved))
        ? null
        : {
            ...(resolved.agent !== current.agent ? { agent: resolved.agent } : {}),
            launch: resolved.launch ?? null
          }
    }
  }
}
