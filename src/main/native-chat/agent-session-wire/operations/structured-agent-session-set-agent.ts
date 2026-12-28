import { agentSessionLeaseReleasedFrom } from '#shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import type {
  SetAgentRequest,
  SetAgentResult
} from '#shared/rpc-contract/structured-agent-session/structured-agent-session-set-agent-params'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionModelCatalogResult } from '#shared/agent-session/agent-session-wire'
import { agentSessionAccountHomesEqual } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { isAgentSessionProviderSwitchReleased } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import {
  structuredTargetSelectionsEqual,
  type AgentSessionChangeOrigin
} from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { finishedListingIds } from '#shared/agent-session/options/model-catalog/structured-agent-session-listing-verified-ids'
import { listedModelDescribing } from '#shared/agent-session/options/model-catalog/structured-agent-session-listed-model'
import { optionCatalogAgent } from '#shared/agent-session/options/option-catalog-agent'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { isNativeLocalLocation } from '#shared/execution-host/execution-host'
import { agentSessionPinnedLaunchDirectory } from '../../../runtime/agent-session/records/agent-session-record-launch-directory'
import {
  buildLaunchOptionsPatch,
  shallowOptionsEqual
} from '../../../runtime/agent-session/records/agent-session-record-options'
import { InvalidArgumentError } from '../../../runtime/rpc/rpc-argument-errors'
import type { AgentModelCatalogReadParams } from '../../agent-model-catalog/agent-model-catalog-service-contract'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import { hostStructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-host-current-work'
import { readHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import { confirmIdleStructuredAgentSessionOption } from '../options/structured-agent-session-idle-option'
import { structuredAgentSessionOptionOverridesRefusal } from '../options/structured-agent-session-option-intent'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'
import {
  queuedPickPermissionMode,
  resolveSwitchModelDisplayLabel
} from './structured-agent-session-provider-handoff'
import {
  commitProviderSwitchOnRecord,
  sessionOwesWorkForProviderSwitch,
  sessionProviderSwitchOwedWorkBlock,
  type ProviderSwitchedHook
} from './structured-agent-session-provider-switch-commit'
import { releaseOutgoingAgent } from './structured-agent-session-queued-target-commit'
import { resolveQueuedStructuredAgentSessionTarget } from './structured-agent-session-queued-target-resolution'
import { rewindInDoubt } from './structured-agent-session-send-preparation'
import { refuseUnsupportedTargetPick } from './structured-agent-session-target-selection'

type Context = StructuredAgentSessionMutationContext & { publishRecordNotes: (id: string) => void }
type Authority = {
  origin?: AgentSessionChangeOrigin
  checkOwner: () => void
  readCatalog: (params: AgentModelCatalogReadParams) => Promise<AgentSessionModelCatalogResult>
  homeSync?: ProviderSwitchedHook
  defaultMatches: () => boolean
}

const selection = (r: AgentSessionRecord) => ({
  agent: r.provider,
  model: r.options?.model,
  effort: r.options?.effort
})
const changed = 'The chat changed during selection. Check its current agent and try again.'

async function requireIdle(ctx: Context, id: string, session: StructuredAgentSessionHostSession) {
  if (
    (await sessionOwesWorkForProviderSwitch(ctx, id, session)) ||
    (await sessionProviderSwitchOwedWorkBlock(ctx, id, session)) ||
    (await session.journal.reads.pendingSubmissions()).length > 0 ||
    (await session.journal.queuedMessages.list()).length > 0 ||
    (await session.journal.queuedMessages.pauses()).some((p) => p.reason !== 'failed') ||
    ctx.readStatusSummary(id)?.awaitsAnswer ||
    ctx.childWorkIncomplete(id)
  ) {
    throw new InvalidArgumentError('Wait for this chat to finish its work and drain its queue.')
  }
}

async function preflight(
  ctx: Context,
  request: SetAgentRequest,
  authority: Authority,
  record: AgentSessionRecord,
  mode: string | undefined
) {
  const { agent, model, effort, sessionId } = request
  const same = agent === record.provider
  const account = same
    ? await ctx.deps.resolveSwitchAccountHome?.(agent, record, record.permissionMode)
    : await resolveQueuedStructuredAgentSessionTarget(ctx, sessionId, { agent })
  if (!account) {
    return null
  }
  if (same) {
    const bound =
      ctx.sessions.get(sessionId)?.child?.accountHome ??
      (await ctx.deps.launchAccountHome?.(record, 'read')) ??
      record.accountHome
    if (!agentSessionAccountHomesEqual(account, bound)) {
      return null
    }
  }
  const catalog = await authority.readCatalog({
    agent: optionCatalogAgent(agent),
    ...(same
      ? {
          sessionId,
          inSessionWorkspace: true,
          workspacePath: agentSessionPinnedLaunchDirectory(record)
        }
      : { workspacePath: agentSessionPinnedLaunchDirectory(record) }),
    waitForListing: true,
    progress: true
  })
  const ids = finishedListingIds(catalog)
  if (!ids || catalog.origin === 'unknown' || catalog.waitExpired) {
    return null
  }
  const rules = ctx.deps.agents.definition(agent)?.restingOptions
  const split = rules?.listedSelection?.({ model }, catalog.models)
  const row = listedModelDescribing(catalog.models, ids, split?.model ?? model)
  if (!row || row.runningOnly) {
    return { error: 'Choose a model listed for this agent.' } as const
  }
  const level = effort ?? split?.effort
  if (
    level &&
    (row.effortsKnown === false ||
      ![...row.efforts, ...(row.chatEfforts ?? [])].some((e) => e.value === level) ||
      (split?.effort && effort && split.effort !== effort))
  ) {
    return { error: 'Choose an effort listed for this model.' } as const
  }
  const confirmed = await ctx.deps.resolveSwitchAccountHome?.(
    agent,
    record,
    same ? record.permissionMode : mode
  )
  return confirmed && agentSessionAccountHomesEqual(account, confirmed) ? { account } : null
}

async function saveChoices(
  ctx: Context,
  session: StructuredAgentSessionHostSession,
  record: AgentSessionRecord,
  request: SetAgentRequest,
  checkCurrent: () => void,
  origin: Authority['origin']
) {
  const { sessionId, model, effort } = request
  const { store, adapter, agents, logger } = ctx.deps
  const options: Record<string, string> = { ...record.options, model }
  if (effort) {
    options.effort = effort
  } else if (model !== record.options?.model) {
    delete options.effort
  }
  if (shallowOptionsEqual(options, record.options ?? {})) {
    return record
  }
  const now = ctx.now()
  const patch = await buildLaunchOptionsPatch(record, options, {
    now,
    by: origin ?? { at: now, via: 'cli' },
    label: resolveSwitchModelDisplayLabel.bind(null, ctx.deps)
  })
  const args = {
    ...patch,
    expectedUpdatedAt: record.updatedAt,
    expectedOptions: record.options ?? {}
  }
  const updated = await store.updateRecord(sessionId, { kind: 'options', args }, checkCurrent)
  const fence = record.lease.runtimeFence
  if (
    updated.lease.runtimeFence !== fence ||
    !shallowOptionsEqual(updated.options ?? {}, options)
  ) {
    throw new InvalidArgumentError(changed)
  }
  const publish = () => ctx.publish(sessionId, session.journal)
  const work = { store, sessions: ctx.sessions }
  if (model !== record.options?.model) {
    adapter.noteModelPick?.({ sessionId, fence })
  }
  publish()
  ctx.publishRecordNotes(sessionId)
  for (const [key, value] of Object.entries(options)) {
    if ((key !== 'model' && key !== 'effort') || value === record.options?.[key]) {
      continue
    }
    const confirming = confirmIdleStructuredAgentSessionOption(
      ctx,
      {
        sessionId,
        journal: session.journal,
        fence,
        adapter,
        agents,
        logger,
        agent: record.provider,
        currentWork: () => hostStructuredAgentSessionCurrentWork(work, sessionId),
        readWork: (op) => readHostStructuredAgentSessionWork(work, sessionId, op),
        persistedOptions: options,
        resolvedBy: request.operationId,
        publish,
        now: ctx.now,
        persistOptions: (next) =>
          store
            .replaceSessionOptions({
              ...args,
              options: next,
              expectedUpdatedAt: updated.updatedAt,
              expectedOptions: options
            })
            .then(() => undefined)
      },
      { key, value }
    )
    ctx.trackProviderOperation?.(confirming)
    void confirming.catch((error) =>
      logger.warn('Idle option confirmation failed', { scope: 'idle-option', sessionId, error })
    )
  }
  return updated
}

export async function setStructuredAgentSessionAgent(
  ctx: Context,
  request: SetAgentRequest,
  authority: Authority
): Promise<SetAgentResult> {
  const { sessionId, agent, model, effort, updateBotDefault } = request
  const { deps } = ctx
  const options = { model, ...(effort ? { effort } : {}) }
  function read() {
    authority.checkOwner()
    const r = deps.store.getRecord(sessionId)
    if (
      !r ||
      deps.store.readOnly ||
      deps.store.deletedChats.hasSession(sessionId) ||
      deps.store.isSessionUnreadable(sessionId) ||
      !isNativeLocalLocation(r.location) ||
      !isAgentSessionProviderSwitchReleased() ||
      deps.isProviderSwitchReleased?.() === false
    ) {
      throw new InvalidArgumentError('Choose a writable local chat with agent switching enabled.')
    }
    if (
      rewindInDoubt(r) ||
      r.lease.unreconciled ||
      r.pendingAccountMove ||
      (r.stagedTargetSelection &&
        !structuredTargetSelectionsEqual(r.stagedTargetSelection, { agent, options }))
    ) {
      throw new InvalidArgumentError('Resolve the pending operation or staged agent choice first.')
    }
    const refusal =
      refuseUnsupportedTargetPick(deps, r, agent) ??
      structuredAgentSessionOptionOverridesRefusal(deps.agents, agent, options)
    if (refusal) {
      throw new InvalidArgumentError(refusal.message)
    }
    const home = deps.onProviderSwitched?.isOwnerHomeSwitch?.(r, agent) ?? false
    if (home !== Boolean(authority.homeSync)) {
      throw new InvalidArgumentError(changed)
    }
    if (Boolean(updateBotDefault) !== (home && agent !== r.provider)) {
      throw new InvalidArgumentError(
        updateBotDefault
          ? '--update-bot-default requires a Home Chat agent switch.'
          : 'Switching this Home Chat changes the bot default agent and launch options. Pass --update-bot-default to confirm.'
      )
    }
    return r
  }
  read()
  const session = await ctx.conversation(sessionId)
  const original = read()
  const epoch = session.journal.physicalCursor().epoch
  const permission = (r: AgentSessionRecord) =>
    queuedPickPermissionMode(agent, undefined, r, deps.configuredPermissionMode)
  const mode = permission(original)
  const checkCurrent = (expected = original) => {
    const latest = read()
    const conversation = deps.store.getConversation(sessionId)
    if (
      ctx.sessions.get(sessionId) !== session ||
      session.journal.physicalCursor().epoch !== epoch ||
      latest.provider !== original.provider ||
      !agentSessionAccountHomesEqual(latest.accountHome, original.accountHome) ||
      latest.lease.runtimeFence !== expected.lease.runtimeFence ||
      latest.updatedAt !== expected.updatedAt ||
      latest.permissionMode !== original.permissionMode ||
      !shallowOptionsEqual(latest.options ?? {}, original.options ?? {}) ||
      !structuredTargetSelectionsEqual(
        original.stagedTargetSelection,
        latest.stagedTargetSelection
      ) ||
      permission(latest) !== mode ||
      ctx.startFlights.get(sessionId) ||
      ctx.childWorkOpen(sessionId) ||
      !conversation ||
      deps.hasOpenDispatch?.(conversation)
    ) {
      throw new InvalidArgumentError(changed)
    }
  }
  await requireIdle(ctx, sessionId, session)
  checkCurrent()
  const ready = await withTimeout(preflight(ctx, request, authority, original, mode), 20000, null)
  if (!ready) {
    throw new InvalidArgumentError('Could not verify the account and model listing on this host.')
  }
  if (!ready.account) {
    throw new InvalidArgumentError(ready.error ?? changed)
  }
  return ctx.serialize(sessionId, async () => {
    await requireIdle(ctx, sessionId, session)
    checkCurrent()
    const previous = selection(original)
    if (agent === original.provider) {
      const updated = await saveChoices(
        ctx,
        session,
        original,
        request,
        checkCurrent,
        authority.origin
      )
      return {
        sessionId,
        previous,
        current: selection(updated),
        status: updated === original ? 'unchanged' : 'applied',
        botDefault: 'unchanged'
      }
    }
    const outgoing = session.child
    const latest = await releaseOutgoingAgent(ctx, sessionId, session, () => {
      checkCurrent()
      return session.child === outgoing && !ctx.childWorkIncomplete(sessionId)
    })
    if (
      !latest ||
      latest === 'unreadable' ||
      (outgoing
        ? !agentSessionLeaseReleasedFrom(latest.lease, original.lease.runtimeFence)
        : latest.lease.runtimeFence !== original.lease.runtimeFence)
    ) {
      throw new InvalidArgumentError(changed)
    }
    await requireIdle(ctx, sessionId, session)
    checkCurrent(latest)
    const updated = await commitProviderSwitchOnRecord(
      { ...ctx, deps: { ...deps, onProviderSwitched: authority.homeSync } },
      sessionId,
      session,
      latest,
      {
        provider: agent,
        accountHome: ready.account,
        options,
        permissionMode: mode,
        pickedPermissionMode: undefined,
        source: 'explicit',
        changedBy: authority.origin ?? { at: ctx.now(), via: 'cli' },
        checkCurrent: () => checkCurrent(latest)
      }
    )
    if (!updated) {
      throw new InvalidArgumentError(changed)
    }
    return {
      sessionId,
      previous,
      current: selection(updated),
      status: 'applied',
      botDefault: !updateBotDefault
        ? 'unchanged'
        : authority.defaultMatches()
          ? 'updated'
          : 'unconfirmed'
    }
  })
}
