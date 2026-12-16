import { recordSettledWorkerUsage } from '../../../orchestration/workers/usage/worker-usage-recorder'
import { summarizeWorkerPromptCache } from '../../../orchestration/workers/usage/worker-dispatch-usage'
import { orchestrationReader } from '../../../orchestration/db/reader-worker/orchestration-reader-client'
import type { WorkerPromptCacheResult } from '../../../../../shared/agent-usage/prompt-cache/prompt-cache-stats'
import { AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY } from '../../../../../shared/automations/automation-runtime-capabilities'
import type { AutomationOwnerPrecondition } from '../../../../../shared/automations/ownership/automation-owner-precondition'
import { remoteRpcContentBudget } from '../../../../../shared/remote-runtime/rpc/remote-rpc-content-budget'
import { defineMethod, type RpcContext, InvalidArgumentError } from '../../core'
import { previewAutomationRunsPage } from './automation-runs-preview-page'
import {
  attachAutomationRunsWaiting,
  attachAutomationRunWaiting
} from '../../../../automations/observation/automation-run-waiting'
import {
  AutomationCreate,
  AutomationId,
  AutomationList,
  AutomationRunNow,
  AutomationRunRef,
  AutomationRuns,
  AutomationUpdate
} from '../../../../../shared/rpc-contract/automations/automation-params'
import { recordAutomationSavedCard } from '../../../automation-saved-card'
import { deleteAutomationRecordingCancelledWait } from '../../../../bots/automations/bot-wait-cancel'
import { LOOK_AROUND_REFUSAL } from '../../../../bots/bot-look-around-policy'
import { automationForClient } from '../../google-rules-for-client'
import {
  assertBotGroupRoomAutomationCaller,
  targetInCallerChat,
  withCallerHome
} from './runs-in-caller-chat'
import { firedWaits, triggerOmissions } from './automation-trigger-omissions'
import { withLiveBotChatTitle } from './live-bot-chat-title'
import { getAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import {
  assertWslMoveAutomationRunsHere,
  withoutWslMoveHostHeldAutomations
} from '../../../../persistence/moving-wsl-projects/quiescence/wsl-move-host-held-automations'
import { AUTOMATION_PROMPT_CACHE_STATS_METHOD } from './automation-prompt-cache-stats'

const userDataPath = (): string => getAppEnvironment().getPath('userData')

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

/** A look-around run only reads, so it can't make or change automations. */
function refuseFromLookAround(callerSessionId: string | undefined, context: RpcContext): void {
  const caller = chatOfCaller(callerSessionId, context)
  if (caller && context.runtime.lookAround?.botOfLook(caller)) {
    throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
  }
}

export const AUTOMATION_METHODS = [
  AUTOMATION_PROMPT_CACHE_STATS_METHOD,
  defineMethod({
    name: 'automation.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AutomationList,
    // The projection retains `automations`, so old clients ignore the added owner metadata.
    handler: async (params, context) => {
      // User-facing only: internal sweeps read the unfiltered list.
      const listed = withoutWslMoveHostHeldAutomations(
        context.runtime.listAutomationsForScope(params),
        userDataPath
      )
      const fired = firedWaits(context.runtime, listed.automations)
      return {
        ...listed,
        ...(await triggerOmissions(context, listed.automations, fired)),
        automations: listed.automations.map((entry) =>
          automationForClient(withLiveBotChatTitle(entry), context)
        ),
        ...(fired.length > 0 ? { firedWaits: fired } : {})
      }
    }
  }),
  defineMethod({
    name: 'automation.show',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AutomationId,
    // Return optional owner metadata for CLI mutations; older hosts omit it and older clients ignore it.
    handler: async (params, context) => {
      const { runtime } = context
      const automation = automationForClient(
        withLiveBotChatTitle(runtime.showAutomation(params.id, params.expectedOwner)),
        context
      )
      const owner = runtime.automationOwnerPrecondition(params.id)
      return {
        automation,
        ...(owner ? { owner } : {}),
        ...(await triggerOmissions(context, [automation]))
      }
    }
  }),
  defineMethod({
    name: 'automation.create',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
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
        automation: automationForClient(withLiveBotChatTitle(automation), context),
        ...(await triggerOmissions(context, [automation]))
      }
    }
  }),
  defineMethod({
    name: 'automation.update',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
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
        automation: automationForClient(withLiveBotChatTitle(automation), context),
        ...(await triggerOmissions(context, [automation]))
      }
    }
  }),
  defineMethod({
    name: 'automation.delete',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AutomationId,
    handler: (params, context) =>
      deleteAutomationRecordingCancelledWait(
        context.runtime,
        params.id,
        mutationOwner(params.id, params.expectedOwner, context)
      )
  }),
  defineMethod({
    name: 'automation.runNow',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AutomationRunNow,
    handler: async (params, context) => {
      const caller = chatOfCaller(params.callerSessionId, context)
      assertWslMoveAutomationRunsHere(context.runtime.showAutomation(params.id), userDataPath)
      return {
        run: await context.runtime.runAutomationNow(
          params.id,
          mutationOwner(params.id, params.expectedOwner, context),
          caller ? { sessionId: caller } : undefined
        )
      }
    }
  }),
  // Its own method: an older host refuses it instead of dropping the run id and running for today.
  defineMethod({
    name: 'automation.rerun',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AutomationRunRef,
    handler: async (params, context) => {
      assertWslMoveAutomationRunsHere(
        context.runtime.showAutomation(params.automationId),
        userDataPath
      )
      return {
        run: await context.runtime.rerunAutomation(
          params.automationId,
          params.runId,
          mutationOwner(params.automationId, params.expectedOwner, context)
        )
      }
    }
  }),
  defineMethod({
    name: 'automation.cancelRun',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AutomationRunRef,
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
    callers: { phone: 'execution-host', teammate: 'refused' },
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
  }),
  defineMethod({
    name: 'automation.workerPromptCache',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime }): Promise<WorkerPromptCacheResult> => {
      const db = runtime.getOrchestrationDb()
      // A failed pass leaves its Dispatches unrecorded, so the client should ask again.
      const pass = recordSettledWorkerUsage(db, runtime.agentUsageClients()).catch(() => true)
      // Answer with what is recorded if collecting runs long; `pending` asks the client back.
      const more = await Promise.race([
        pass,
        new Promise<true>((resolve) => setTimeout(() => resolve(true), 2_000).unref?.())
      ])
      const recorded = await orchestrationReader().read(db, 'workerDispatchUsage', {
        now: Date.now()
      })
      return { agents: summarizeWorkerPromptCache(recorded), pending: more }
    }
  })
]
