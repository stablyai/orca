import { BOT_AGENTS, type Bot, type BotAgent } from '../../shared/bot-types'
import type { BotAgentSwitchFailureReason } from '../../shared/telemetry/schemas/telemetry-bot-outcome-schemas'
import * as bo from '../telemetry/bot-outcomes'
import {
  mergeBotAgentSetup,
  sameBotAgentSetup,
  type BotAgentSetup
} from '../../shared/bots/bot-agent-setup'
import { BotLaunchSchema, botLaunchFromChoices, type BotLaunch } from '../../shared/bots/bot-launch'
import type { BotUpdateParams } from '../../shared/rpc-contract/bots-params'
import type { AgentSessionModelCatalogResult } from '../../shared/agent-session/agent-session-wire'
import { optionCatalogAgent } from '../../shared/agent-session/options/option-catalog-agent'
import { finishedListingIds } from '../../shared/agent-session/options/model-catalog/structured-agent-session-listing-verified-ids'
import { keptSetupCatalog } from '../../shared/agent-launch/picker/agent-launch-kept-setup-catalog'
import { getAgentSessionOptionLaunchCatalog } from '../../shared/agent-session/options/agent-session-option-catalog'
import { piModelOptionIdRefusal } from '../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-pi'
import { readAgentSessionUnavailable } from '../../shared/agent-session/failures/agent-session-availability'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import * as choicesMod from '../runtime/rpc/methods/bots-agent-choices'
import { InvalidArgumentError } from '../runtime/rpc/core'
import * as callerMod from '../runtime/rpc/callers/rpc-caller-identity'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { botHomeFolder } from './bot-home'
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
  off: 'is turned off in Agent settings on this host',
  'not-installed': 'is not installed on this host',
  'too-old': 'CLI on this host is too old for bot chats',
  windows: 'is not supported for bot chats on Windows',
  'check-failed': 'availability could not be verified on this host'
}

function assertAgentRunnable(
  agent: BotAgent,
  choices: choicesMod.HostBotAgentChoices,
  allowInstallFirst: boolean
): void {
  const canUse = (id: BotAgent) =>
    choices.unavailable[id] === undefined ||
    (allowInstallFirst &&
      choices.unavailable[id] === 'not-installed' &&
      choices.agents.includes(id))
  if (canUse(agent)) {
    return
  }
  const reason = choices.unavailable[agent]
  const runnable = BOT_AGENTS.filter(canUse)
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
  opts: { cliHints: boolean; selectedModel?: string; preservedModel?: string },
  onFail?: (r: BotAgentSwitchFailureReason) => void
): Promise<CatalogContext> {
  const catalogAgent = optionCatalogAgent(agent)
  const service = await runtime.structuredAgentModelCatalog()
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
  onFail?.(
    bo.catalogSwitchFailureReason(
      raw.waitExpired,
      readAgentSessionUnavailable(raw.unavailable)?.reason
    )
  )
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

/** Runs host-side eligibility/catalog checks outside BotController's lock, then resolves inside the lock. */
export async function prepareBotAgentSetupUpdate(
  runtime: OrcaRuntimeService,
  botId: string,
  updates: Pick<BotUpdateParams['updates'], 'setupEdit' | 'agent' | 'launch'>,
  caller?: callerMod.RpcCallerIdentity,
  onStage?: (stage: bo.BotAgentSwitchStageEvent) => void
) {
  const sw = bo.createSwitchStageGuard(onStage)
  const reqAgent = updates.setupEdit?.agent ?? updates.agent
  const snapshot = runtime.bots.list().find((entry) => entry.id === botId)
  if (!snapshot) {
    sw.fail(reqAgent !== undefined, 'bot_not_found')
    throw new Error('bot_not_found')
  }
  const isCli = updates.setupEdit !== undefined || callerMod.isAgentRpcCaller(caller)
  const boundHome = botHomeFolder(snapshot)
  const boundSetup = setupOf(snapshot)
  const reqDiff = reqAgent !== undefined && reqAgent !== snapshot.agent
  const tentative = sw.run(reqDiff, 'invalid_setup', () =>
    computeNextSetup(snapshot, updates, null)
  )
  const agentSwitch = tentative.agent !== snapshot.agent
  if (agentSwitch) {
    onStage?.({ kind: 'requested' })
    const choices = await choicesMod
      .hostBotAgentChoices(runtime)
      .catch((e) => (sw.fail(true, 'agent_unavailable'), Promise.reject(e)))
    sw.run(true, 'agent_unavailable', () => assertAgentRunnable(tentative.agent, choices, !isCli))
  }
  let ctx: CatalogContext | null = null
  const validate = (agent: BotAgent, launch: BotLaunch) =>
    ctx && validateBotLaunch(agent, launch, ctx, runtime.requireStore().getSettings(), isCli)
  if (
    (agentSwitch || !sameBotAgentSetup(boundSetup, setupOf(tentative))) &&
    tentative.validateLaunch
  ) {
    const defaultModel =
      runtime.requireStore().getSettings().agentLaunchChoices?.[tentative.agent]?.model?.trim() ||
      undefined
    let catFail: BotAgentSwitchFailureReason = 'catalog_unavailable'
    const opts = {
      cliHints: isCli,
      selectedModel: tentative.launch?.model ?? defaultModel,
      preservedModel: !agentSwitch ? snapshot.launch?.model : undefined
    }
    ctx = await loadCatalogContext(
      runtime,
      tentative.agent,
      boundHome,
      opts,
      (r) => void (catFail = r)
    ).catch((e) => (sw.fail(agentSwitch, catFail), Promise.reject(e)))
    sw.run(agentSwitch, 'invalid_setup', () => {
      const checked = computeNextSetup(snapshot, updates, ctx)
      void (checked.launch && validate(checked.agent, checked.launch))
    })
  }
  const failConc = (m: string): never => (sw.fail(agentSwitch, 'concurrent_edit'), invalid(m))
  return {
    resolve: (current: Bot): { agent?: BotAgent; launch?: BotLaunch | null } | null => {
      if (current.agent !== snapshot.agent || botHomeFolder(current) !== boundHome) {
        failConc('Bot agent or home folder changed concurrently; retry your update.')
      }
      const currentSetup = setupOf(current)
      const resolved = sw.run(agentSwitch, 'invalid_setup', () =>
        computeNextSetup(current, updates, ctx)
      )
      if (resolved.validateLaunch && !ctx && !sameBotAgentSetup(boundSetup, currentSetup)) {
        failConc('Bot launch settings changed concurrently; retry your update.')
      }
      if (resolved.validateLaunch && resolved.launch) {
        sw.run(agentSwitch, 'invalid_setup', () => validate(resolved.agent, resolved.launch!))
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
