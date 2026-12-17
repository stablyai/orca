import '../../../../../shared/remote-runtime/protocol/protocol-version'
import { AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY } from '../../../../../shared/automations/automation-runtime-capabilities'
import {
  assertAutomationDefinitionVersion,
  type AutomationOwnerPrecondition
} from '../../../../../shared/automations/ownership/automation-owner-precondition'
import { remoteRpcContentBudget } from '../../../../../shared/remote-runtime/rpc/remote-rpc-content-budget'
import { defineMethod, type RpcContext, InvalidArgumentError } from '../../core'
import { previewAutomationRunsPage } from './automation-runs-preview-page'
import {
  attachAutomationRunsWaiting,
  attachAutomationRunWaiting
} from '../../../../automations/observation/automation-run-waiting'
import {
  AutomationCommitMove,
  AutomationCreate,
  AutomationId,
  AutomationList,
  AutomationRunCancel,
  AutomationRunNow,
  AutomationRuns,
  AutomationUpdate
} from '../../../../../shared/rpc-contract/automations/automation-params'
import { recordAutomationSavedCard } from '../../../automation-saved-card'
import { deleteAutomationRecordingCancelledWait } from '../../../../bots/bot-wait-cancel'
import { LOOK_AROUND_REFUSAL } from '../../../../bots/bot-look-around-policy'
import { automationForClient, readsGoogleRules } from '../../google-rules-for-client'
import {
  assertBotGroupRoomAutomationCaller,
  targetInCallerChat,
  withCallerHome
} from './runs-in-caller-chat'
import type { Automation } from '../../../../../shared/automations/automation-definition'
import { isAgentRpcCaller } from '../../callers/rpc-caller-identity'
import { cloudEventRules } from '../../../../../shared/bot-event-sources'
import { onceClaimed } from '../../../../../shared/automation-once'

function mutationOwner(
  id: string,
  expectedOwner: AutomationOwnerPrecondition | undefined,
  context: RpcContext
): AutomationOwnerPrecondition | undefined {
  if (
    expectedOwner ||
    context.clientCapabilities === undefined ||
    context.clientCapabilities.includes(AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY)
  ) {
    return expectedOwner
  }
  // Legacy clients cannot echo owner metadata, so snapshot it at the RPC boundary.
  return context.runtime.automationOwnerPrecondition(id) ?? undefined
}

/** A session id names a chat only on its own host, so a paired client's claim names none. */
function chatOfCaller(
  callerSessionId: string | undefined,
  context: Pick<RpcContext, 'pairedDeviceId'>
): string | undefined {
  return context.pairedDeviceId === undefined ? callerSessionId : undefined
}

/** Waits whose one run has started: each is deleted once that run finishes, not waiting meanwhile. */
function firedWaits(
  runtime: Pick<RpcContext['runtime'], 'listAutomationRunsByAutomation'>,
  automations: readonly Automation[]
): string[] {
  const waits = automations.filter((automation) => automation.once).map(({ id }) => id)
  if (waits.length === 0) {
    return []
  }
  try {
    const runs = runtime.listAutomationRunsByAutomation(waits)
    return waits.filter((id) => onceClaimed(runs.get(id) ?? []))
  } catch {
    // Unreadable run history must not fail the list; its waits read as before.
    return []
  }
}

// Compute against the full host inventory, but only return rules in the CLI's visible rows.
function triggerOmissions(context: RpcContext, rows: readonly Automation[], fired?: string[]) {
  if (!isAgentRpcCaller(context.caller)) {
    return {}
  }
  const finished = new Set(fired ?? firedWaits(context.runtime, rows))
  const visible = rows.filter(
    (row) =>
      row.enabled &&
      row.bot &&
      row.on?.length &&
      cloudEventRules(row.on).length &&
      !finished.has(row.id)
  )
  if (visible.length === 0) {
    return {}
  }
  try {
    const omitted = context.runtime.getConnectorCloud()?.omittedTriggers()
    if (!omitted?.length) {
      return {}
    }
    const byAutomation = Map.groupBy(omitted, (rule) => rule.automationId)
    const entries = visible.flatMap(({ id, on, bot }) => {
      const rules = byAutomation.get(id)
      if (!rules) {
        return []
      }
      const allowed = new Set(on?.map((rule) => rule.id))
      const ids = rules.flatMap((rule) =>
        rule.botId === bot?.botId && allowed.has(rule.id) ? [rule.id] : []
      )
      return ids.length ? [[id, ids] as const] : []
    })
    return entries.length ? { omittedTriggerIds: Object.fromEntries(entries) } : {}
  } catch {
    // An unavailable connector must not turn a successful save into an error.
    return {}
  }
}

/** A look-around run only reads, so it can't make or change automations. */
function refuseFromLookAround(callerSessionId: string | undefined, context: RpcContext): void {
  const caller = chatOfCaller(callerSessionId, context)
  if (caller && context.runtime.lookAround?.botOfLook(caller)) {
    throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
  }
}

export const AUTOMATION_METHODS = [
  defineMethod({
    name: 'automation.list',
    permission: 'workspace',
    share: 'not-shared',
    params: AutomationList,
    // The projection retains `automations`, so old clients ignore the added owner metadata.
    handler: (params, context) => {
      const listed = context.runtime.listAutomationsForScope(params)
      const fired = firedWaits(context.runtime, listed.automations)
      return {
        ...listed,
        ...triggerOmissions(context, listed.automations, fired),
        ...(readsGoogleRules(context)
          ? {}
          : {
              automations: listed.automations.map((entry) => automationForClient(entry, context))
            }),
        ...(fired.length > 0 ? { firedWaits: fired } : {})
      }
    }
  }),
  defineMethod({
    name: 'automation.show',
    permission: 'workspace',
    share: 'not-shared',
    params: AutomationId,
    // Return optional owner metadata for CLI mutations; older hosts omit it and older clients ignore it.
    handler: (params, context) => {
      const { runtime } = context
      const automation = automationForClient(
        runtime.showAutomation(params.id, params.expectedOwner),
        context
      )
      const owner = runtime.automationOwnerPrecondition(params.id)
      return { automation, ...(owner ? { owner } : {}), ...triggerOmissions(context, [automation]) }
    }
  }),
  defineMethod({
    name: 'automation.create',
    permission: 'workspace',
    share: 'not-shared',
    params: AutomationCreate,
    handler: async ({ callerSessionId, runsInDefault, waitInCallerChat, ...params }, context) => {
      refuseFromLookAround(callerSessionId, context)
      const caller = chatOfCaller(callerSessionId, context)
      const inChat =
        params.bot &&
        (runsInDefault ||
          (params.once && (waitInCallerChat || (params.bot.runsIn === 'chat' && !params.bot.chat))))
          ? await targetInCallerChat(context.runtime, caller, params.bot, Boolean(params.once))
          : params.bot
      const bot = inChat && withCallerHome(context.runtime, caller, inChat)
      assertBotGroupRoomAutomationCaller(bot, caller, context)
      const { plugin } = context
      const input = { ...params, bot }
      const automation = plugin
        ? await context.runtime.createAutomation(
            // Provenance comes from the in-process caller only; params cannot claim it.
            { ...input, createdBy: { kind: 'plugin', pluginKey: plugin.key, name: plugin.name } },
            undefined,
            // A plugin disabled while the target resolved must not leave an automation it owns.
            plugin.assertActive
          )
        : await context.runtime.createAutomation(input)
      recordAutomationSavedCard(caller, 'created', automation)
      return {
        automation: automationForClient(automation, context),
        ...triggerOmissions(context, [automation])
      }
    }
  }),
  defineMethod({
    name: 'automation.update',
    permission: 'workspace',
    share: 'not-shared',
    params: AutomationUpdate,
    handler: async (params, context) => {
      refuseFromLookAround(params.callerSessionId, context)
      const caller = chatOfCaller(params.callerSessionId, context)
      assertBotGroupRoomAutomationCaller(params.updates.bot, caller, context)
      const expectedOwner = mutationOwner(params.id, params.expectedOwner, context)
      const current = context.runtime.showAutomation(params.id, expectedOwner)
      assertBotGroupRoomAutomationCaller(current.bot, caller, context)
      const automation = await context.runtime.updateAutomation(params.id, params.updates, {
        expectedOwner,
        destination: params.destination,
        expectedWorkspaceMode: params.expectedWorkspaceMode,
        unchangedSince: current
      })
      recordAutomationSavedCard(caller, 'updated', automation)
      return {
        automation: automationForClient(automation, context),
        ...triggerOmissions(context, [automation])
      }
    }
  }),
  defineMethod({
    name: 'automation.delete',
    permission: 'workspace',
    share: 'not-shared',
    params: AutomationId,
    handler: (params, context) =>
      deleteAutomationRecordingCancelledWait(
        context.runtime,
        params.id,
        mutationOwner(params.id, params.expectedOwner, context)
      )
  }),
  defineMethod({
    name: 'automation.commitMove',
    permission: 'workspace',
    share: 'not-shared',
    params: AutomationCommitMove,
    handler: async ({ id, expectedOwner, expectedDefinition, action }, context) => {
      const owner = mutationOwner(id, expectedOwner, context)
      if (action === 'verify') {
        const automation = context.runtime.showAutomation(id, owner)
        assertAutomationDefinitionVersion(automation, expectedDefinition)
        return { automation: automationForClient(automation, context) }
      }
      if (action === 'delete') {
        return deleteAutomationRecordingCancelledWait(
          context.runtime,
          id,
          owner,
          expectedDefinition
        )
      }
      const automation = await context.runtime.updateAutomation(
        id,
        { enabled: true },
        {
          expectedOwner: owner,
          expectedDefinition
        }
      )
      return { automation: automationForClient(automation, context) }
    }
  }),
  defineMethod({
    name: 'automation.runNow',
    permission: 'workspace',
    share: 'not-shared',
    params: AutomationRunNow,
    handler: async (params, context) => {
      const caller = chatOfCaller(params.callerSessionId, context)
      return {
        run: await context.runtime.runAutomationNow(
          params.id,
          mutationOwner(params.id, params.expectedOwner, context),
          caller ? { sessionId: caller } : undefined
        )
      }
    }
  }),
  defineMethod({
    name: 'automation.cancelRun',
    permission: 'workspace',
    share: 'not-shared',
    params: AutomationRunCancel,
    handler: async (params, context) => ({
      run: await context.runtime.cancelAutomationRun(
        params.automationId,
        params.runId,
        mutationOwner(params.automationId, params.expectedOwner, context)
      )
    })
  }),
  defineMethod({
    name: 'automation.runs',
    permission: 'workspace',
    share: 'not-shared',
    params: AutomationRuns,
    handler: async (params, { runtime, requestId }) => {
      const waitingDeps = { terminals: runtime }
      if (params.runId !== undefined) {
        if (!params.automationId) {
          throw new Error('A run id requires an automation id.')
        }
        return {
          run: await attachAutomationRunWaiting(
            runtime.showAutomationRun(params.automationId, params.runId, params.expectedOwner),
            waitingDeps
          )
        }
      }
      if (params.preview) {
        const page = runtime.listAutomationRunsPage(
          params.automationId,
          params.expectedOwner,
          params.limit,
          params.cursor
        )
        return previewAutomationRunsPage(
          {
            ...page,
            runs: await attachAutomationRunsWaiting(page.runs, waitingDeps)
          },
          remoteRpcContentBudget(requestId ?? '')
        )
      }
      if (params.limit !== undefined || params.cursor !== undefined) {
        const page = runtime.listAutomationRunsPage(
          params.automationId,
          params.expectedOwner,
          params.limit,
          params.cursor
        )
        return {
          ...page,
          runs: await attachAutomationRunsWaiting(page.runs, waitingDeps)
        }
      }
      return {
        runs: await attachAutomationRunsWaiting(
          runtime.listAutomationRuns(params.automationId, params.expectedOwner),
          waitingDeps
        )
      }
    }
  })
]
