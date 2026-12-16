import { BOT_AGENTS, type Bot, type BotAgent } from '../../shared/bot-types'
import {
  mergeBotAgentSetup,
  sameBotAgentSetup,
  type BotAgentSetup
} from '../../shared/bots/bot-agent-setup'
import { botLaunchFromChoices, type BotLaunch } from '../../shared/bots/bot-launch'
import type { BotUpdateParams } from '../../shared/rpc-contract/bots-params'
import type { AgentSessionModelCatalogResult } from '../../shared/agent-session/agent-session-wire'
import { optionCatalogAgent } from '../../shared/agent-session/options/option-catalog-agent'
import { finishedListingIds } from '../../shared/agent-session/options/model-catalog/structured-agent-session-listing-verified-ids'
import { keptSetupCatalog } from '../../shared/agent-launch/picker/agent-launch-kept-setup-catalog'
import { getAgentSessionOptionLaunchCatalog } from '../../shared/agent-session/options/agent-session-option-catalog'
import { readAgentSessionUnavailable } from '../../shared/agent-session/failures/agent-session-availability'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import {
  hostBotAgentChoices,
  type HostBotAgentChoices
} from '../runtime/rpc/methods/bots-agent-choices'
import { InvalidArgumentError } from '../runtime/rpc/core'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { botHomeFolder } from './bot-home'
import {
  reconcileCarriedOptions,
  validateBotLaunch,
  type CatalogContext
} from './bot-agent-setup-catalog-rules'

export type BotSetupValidationDeps = {
  agentChoices?: (runtime: OrcaRuntimeService) => Promise<HostBotAgentChoices>
  homeFolder?: (bot: Pick<Bot, 'folder'>) => string
}
export type PreparedBotAgentSetupUpdate = {
  resolve: (current: Bot) => { agent?: BotAgent; launch?: BotLaunch | null } | null
}

const setupOf = (bot: Pick<Bot, 'agent' | 'launch'>): BotAgentSetup => ({
  agent: bot.agent,
  ...(bot.launch ? { launch: bot.launch } : {})
})

function isModelDiscoveryUnavailable(agent: string): boolean {
  const spec = acpLaunchSpecFor(agent)
  if (!spec) {
    return false
  }
  const specs = [
    spec,
    ...(spec.hostBackend ? [spec.hostBackend.spec, ...(spec.hostBackend.otherSpecs ?? [])] : [])
  ]
  return specs.every((entry) => entry.modelDiscovery.kind === 'unavailable')
}

const UNAVAILABLE_REASONS: Readonly<Record<string, string>> = {
  off: 'is turned off in Agent settings on this host',
  'not-installed': 'is not installed on this host',
  'too-old': 'CLI on this host is too old for bot chats',
  windows: 'is not supported for bot chats on Windows',
  'check-failed': 'availability could not be verified on this host'
}

function assertAgentRunnable(agent: BotAgent, choices: HostBotAgentChoices): void {
  const reason = choices.unavailable[agent]
  if (reason === undefined) {
    return
  }
  const runnable = BOT_AGENTS.filter((id) => choices.unavailable[id] === undefined)
  const note = runnable.length
    ? `Available agents on this host: ${runnable.join(', ')}.`
    : 'No runnable bot agents are currently available on this host.'
  throw new InvalidArgumentError(
    `Bot agent "${agent}" ${UNAVAILABLE_REASONS[reason] ?? 'cannot run bot chats on this host'}. ${note}`
  )
}

function describeCatalogFailure(agent: BotAgent, catalog: AgentSessionModelCatalogResult): string {
  if (catalog.waitExpired) {
    return `Timed out waiting for ${agent} to list available models on this host. Try again, or use --model default to reset.`
  }
  const reason = readAgentSessionUnavailable(catalog.unavailable)?.reason
  const byReason: Record<string, string> = {
    cliMissing: `the ${agent} CLI is missing on this host`,
    agentCommandNotRunnable: `the configured ${agent} command cannot run on this host`,
    notSignedIn: `the ${agent} account is signed out on this host`
  }
  const detail =
    (reason && byReason[reason]) ||
    (catalog.listingInProgress
      ? 'model discovery is still in progress on this host. Try again'
      : `the host could not load its model catalog. Check that ${agent} is signed in and working, or use --model default to reset`)
  return `Could not verify models for ${agent}: ${detail}.`
}

async function loadCatalogContext(
  runtime: OrcaRuntimeService,
  agent: BotAgent,
  workspacePath: string
): Promise<CatalogContext> {
  const catalogAgent = optionCatalogAgent(agent)
  const service = await runtime.structuredAgentModelCatalog()
  const raw: AgentSessionModelCatalogResult = service
    ? await service.read({
        agent: catalogAgent,
        waitForListing: true,
        workspacePath,
        progress: false
      })
    : { origin: 'unknown' }
  const verifiedIds =
    raw.origin !== 'unknown' && !raw.waitExpired ? finishedListingIds(raw) : undefined
  if (raw.origin !== 'unknown' && verifiedIds?.length) {
    const filtered = keptSetupCatalog(catalogAgent, raw)
    if (filtered.origin !== 'unknown') {
      return { kind: 'live', catalogAgent, catalog: filtered, verifiedIds }
    }
  }
  if (isModelDiscoveryUnavailable(catalogAgent)) {
    const staticCatalog = getAgentSessionOptionLaunchCatalog(catalogAgent)
    return staticCatalog?.models.length
      ? { kind: 'static', catalogAgent, staticCatalog }
      : { kind: 'uncatalogued', catalogAgent }
  }
  throw new InvalidArgumentError(describeCatalogFailure(agent, raw))
}

function computeNextSetup(
  current: Pick<Bot, 'agent' | 'launch'>,
  updates: Pick<BotUpdateParams['updates'], 'setupEdit' | 'agent' | 'launch'>,
  ctx: CatalogContext
): { agent: BotAgent; launch: BotLaunch | undefined; validateLaunch: boolean } {
  if (updates.setupEdit) {
    const edit = updates.setupEdit
    const merged = mergeBotAgentSetup(setupOf(current), edit, {
      reconcileModelOptions:
        ctx.kind === 'none' ? undefined : (a, m, c) => reconcileCarriedOptions(a, m, c, ctx)
    })
    if (!merged.ok) {
      throw new InvalidArgumentError(merged.message)
    }
    return {
      agent: merged.setup.agent ?? current.agent,
      launch: merged.setup.launch,
      validateLaunch:
        merged.setup.launch !== undefined &&
        (typeof edit.model === 'string' || typeof edit.effort === 'string')
    }
  }
  const agent = updates.agent ?? current.agent
  if (updates.launch === null || (updates.launch === undefined && agent !== current.agent)) {
    return { agent, launch: undefined, validateLaunch: false }
  }
  if (updates.launch === undefined) {
    return { agent, launch: current.launch, validateLaunch: false }
  }
  if (updates.launch.options && 'model' in updates.launch.options) {
    throw new InvalidArgumentError(
      'Launch options cannot contain nested "model"; set model at the top level.'
    )
  }
  const normalized = botLaunchFromChoices(updates.launch)
  if (
    (updates.launch.model !== undefined && normalized?.model !== updates.launch.model) ||
    Object.entries(updates.launch.options ?? {}).some(([k, v]) => normalized?.options?.[k] !== v)
  ) {
    throw new InvalidArgumentError('Invalid launch choice')
  }
  return { agent, launch: normalized, validateLaunch: normalized !== undefined }
}

/** Runs host-side eligibility/catalog checks outside BotController's lock, then resolves inside the lock. */
export async function prepareBotAgentSetupUpdate(
  runtime: OrcaRuntimeService,
  botId: string,
  updates: Pick<BotUpdateParams['updates'], 'setupEdit' | 'agent' | 'launch'>,
  deps: BotSetupValidationDeps = {}
): Promise<PreparedBotAgentSetupUpdate> {
  const snapshot = runtime.bots.list().find((entry) => entry.id === botId)
  if (!snapshot) {
    throw new Error('bot_not_found')
  }
  const resolveHome = deps.homeFolder ?? botHomeFolder
  const boundHome = resolveHome(snapshot)
  const boundSetup = setupOf(snapshot)
  const tentative = computeNextSetup(snapshot, updates, { kind: 'none' })
  const agentSwitch = tentative.agent !== snapshot.agent
  if (agentSwitch) {
    assertAgentRunnable(tentative.agent, await (deps.agentChoices ?? hostBotAgentChoices)(runtime))
  }
  let ctx: CatalogContext = { kind: 'none' }
  const validate = (agent: BotAgent, launch: BotLaunch) =>
    validateBotLaunch(agent, launch, ctx, runtime.requireStore().getSettings())
  if (
    (agentSwitch || !sameBotAgentSetup(boundSetup, setupOf(tentative))) &&
    tentative.validateLaunch
  ) {
    ctx = await loadCatalogContext(runtime, tentative.agent, boundHome)
    const checked = computeNextSetup(snapshot, updates, ctx)
    if (checked.launch) {
      validate(checked.agent, checked.launch)
    }
  }
  return {
    resolve: (current) => {
      if (current.agent !== snapshot.agent || resolveHome(current) !== boundHome) {
        throw new InvalidArgumentError(
          'Bot agent or home folder changed concurrently; retry your update.'
        )
      }
      const currentSetup = setupOf(current)
      const resolved = computeNextSetup(current, updates, ctx)
      if (
        resolved.validateLaunch &&
        ctx.kind === 'none' &&
        !sameBotAgentSetup(boundSetup, currentSetup)
      ) {
        throw new InvalidArgumentError(
          'Bot launch settings changed concurrently; retry your update.'
        )
      }
      if (resolved.validateLaunch && resolved.launch && ctx.kind !== 'none') {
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
