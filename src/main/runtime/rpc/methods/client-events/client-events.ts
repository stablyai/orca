import {
  getRegisteredSshState,
  listRegisteredSshTargets
} from '../../../../ssh/targets/ssh-target-registry'
import { getPublicSshState } from '../../../hosts/platform-probe/public-ssh-state'
import { defineMethod, defineStreamingMethod } from '../../core'
import {
  ClaimLegacyJournalRetirementParams,
  ClientEventsSubscribeParams,
  ClientEventsUnsubscribeParams
} from '../../../../../shared/rpc-contract/client-ui/client-events-params'
import { BROWSER_CLIENT_HOST_REQUEST_CAPABILITY } from '../../../../../shared/browser/client-hosting/browser-client-host-request-protocol'
import { getBrowserHostRequestRegistry } from '../../../browser-host/leases/browser-host-request-registry'
import { GOOGLE_SETUP_CARDS_CLIENT_CAPABILITY } from '../../../../../shared/google/google-connect-types'
import { registerGoogleCardRenderer } from '../../../../google/google-card-reach'
import {
  STRUCTURED_CHAT_START_TELEMETRY_CLIENT_CAPABILITY,
  STRUCTURED_CHAT_PROMPT_TELEMETRY_CLIENT_CAPABILITY
} from '../../../../../shared/agent-session/requests/structured-chat-dispatch-telemetry'
import { subscribeStructuredChatTelemetry } from '../../../../telemetry/structured-chat-dispatch'
import { structuredCallerFor } from '../structured-sessions/creation/structured-agent-session-gate'
import { getLegacyJournalRetirementRelay } from '../../../../native-chat/agent-session-journal/journal-legacy-retirement-relay'
import {
  LEGACY_JOURNAL_RETIREMENT_AVAILABLE,
  LEGACY_JOURNAL_RETIREMENT_CLIENT_CAPABILITY
} from '../../../../../shared/remote-runtime/protocol/legacy-journal-retirement-relay'
import type { RpcContext } from '../../core'
import type { BotNeedsYouCounts } from '../../../../../shared/bots/bot-change-scope'
import { needsLegacyBotCounts } from '../bots-list-facts'

function legacyJournalRetirementDevice(ctx: RpcContext): string | undefined {
  return ctx.clientKind === 'runtime' &&
    ctx.caller?.kind === 'paired-device' &&
    !ctx.caller.agent &&
    ctx.clientCapabilities?.includes(LEGACY_JOURNAL_RETIREMENT_CLIENT_CAPABILITY)
    ? ctx.caller.deviceId
    : undefined
}

let clientEventSubscriptionSeq = 0

// Older desktops share one age-filtered read per item notice.
const legacyBotCounts = new WeakMap<BotNeedsYouCounts, Promise<BotNeedsYouCounts | null>>()

function legacyCountsForNotice(runtime: RpcContext['runtime'], counts: BotNeedsYouCounts) {
  let legacy = legacyBotCounts.get(counts)
  if (!legacy) {
    legacy = runtime.botItems.needsYouCounts(counts.at, true).catch(() => null)
    legacyBotCounts.set(counts, legacy)
  }
  return legacy
}

export const CLIENT_EVENT_METHODS = [
  defineStreamingMethod({
    name: 'runtime.clientEvents.subscribe',
    permission: 'workspace',
    params: ClientEventsSubscribeParams,
    handler: async (params, ctx, emit) => {
      const { runtime, connectionId, clientKind, pairedDeviceId, clientCapabilities } = ctx
      await new Promise<void>((resolve) => {
        const legacyNeedsYou = needsLegacyBotCounts(ctx)
        let lastBotNotice = Promise.resolve()
        let subscribed = true
        // Mobile discards terminalSideEffects; filter per-OSC batch frames before they cross the relay.
        const unsubscribe = runtime.onClientEvent(
          (event) => {
            // Only a desktop keeps an agent CLI update list; a phone would search its query cache for nothing.
            // Phones keep no desktop sidebar lineage either, so a Dispatch write is noise there.
            if (
              (event.type === 'agentCliUpdateFinished' ||
                event.type === 'agentOrchestrationChanged' ||
                event.type === 'activityMarksChanged') &&
              clientKind === 'mobile'
            ) {
              return
            }
            if (event.type === 'botsChanged' && legacyNeedsYou) {
              const { needsYou, ...notice } = event
              const read =
                needsYou && clientKind !== 'mobile'
                  ? legacyCountsForNotice(runtime, needsYou)
                  : null
              lastBotNotice = lastBotNotice
                .then(async () => {
                  const legacy = await read
                  if (subscribed) {
                    emit(legacy ? { ...notice, needsYou: legacy } : notice)
                  }
                })
                .catch((error: unknown) =>
                  console.warn('[bots] sending legacy bot counts failed', error)
                )
              return
            }
            emit(event)
          },
          { consumesTerminalSideEffects: clientKind !== 'mobile' }
        )
        const unregisterHostVolunteer =
          params.browserHostRequests === true &&
          clientKind === 'runtime' &&
          pairedDeviceId &&
          clientCapabilities?.includes(BROWSER_CLIENT_HOST_REQUEST_CAPABILITY)
            ? getBrowserHostRequestRegistry(runtime).register({ pairedDeviceId, emit })
            : undefined
        const unregisterCardRenderer =
          clientKind === 'runtime' &&
          clientCapabilities?.includes(GOOGLE_SETUP_CARDS_CLIENT_CAPABILITY)
            ? registerGoogleCardRenderer()
            : undefined
        const readsStarts = clientCapabilities?.includes(
          STRUCTURED_CHAT_START_TELEMETRY_CLIENT_CAPABILITY
        )
        const readsPrompts =
          ctx.caller?.kind === 'paired-device' &&
          clientKind === 'runtime' &&
          clientCapabilities?.includes(STRUCTURED_CHAT_PROMPT_TELEMETRY_CLIENT_CAPABILITY)
        const unsubscribeTelemetry =
          readsStarts || readsPrompts
            ? subscribeStructuredChatTelemetry((event, callerKey) => {
                if (
                  callerKey === structuredCallerFor(ctx).callerKey &&
                  (event.type === 'structuredChatPromptAccepted' ? readsPrompts : readsStarts)
                ) {
                  emit(event)
                }
              })
            : undefined

        let unsubscribeRetirement: (() => void) | undefined
        const seq = ++clientEventSubscriptionSeq
        const subscriptionId = `runtime-client-events-${connectionId ?? 'inproc'}-${seq}`
        runtime.registerSubscriptionCleanup(
          subscriptionId,
          () => {
            subscribed = false
            unsubscribe()
            unregisterHostVolunteer?.()
            unregisterCardRenderer?.()
            unsubscribeTelemetry?.()
            unsubscribeRetirement?.()
            emit({ type: 'end' })
            resolve()
          },
          connectionId
        )

        // Listen before snapshotting to close the subscribe race and replay sleep state missed during disconnect.
        for (const event of runtime.getTerminalSleepClientEventSnapshot?.() ?? []) {
          emit(event)
        }
        for (const event of runtime.getNativeChatLaunchDraftResolutionClientEventSnapshot?.() ??
          []) {
          emit(event)
        }
        const sshStates = listRegisteredSshTargets().flatMap((target) => {
          const state = getPublicSshState(getRegisteredSshState(target.id) ?? null)
          return state ? [{ targetId: target.id, state }] : []
        })
        const settings = runtime.getClientSettings()
        // Listen before snapshotting to close reload gaps without exposing HUB-private target configuration.
        emit({
          type: 'ready',
          subscriptionId,
          snapshot: {
            sshStates,
            nativeChatQueueFollowUps: settings.nativeChatQueueFollowUps,
            nativeChatCiResultLines: settings.nativeChatCiResultLines
          }
        })
        const retirementDevice = legacyJournalRetirementDevice(ctx)
        if (retirementDevice) {
          unsubscribeRetirement = getLegacyJournalRetirementRelay()?.subscribe(
            retirementDevice,
            () => emit({ type: LEGACY_JOURNAL_RETIREMENT_AVAILABLE })
          )
        }
      })
    }
  }),
  defineMethod({
    name: 'runtime.clientEvents.claimLegacyJournalRetirement',
    permission: 'workspace',
    params: ClaimLegacyJournalRetirementParams,
    handler: async ({ consumer, notAccepting, result }, ctx) => {
      const device = legacyJournalRetirementDevice(ctx)
      const relay = getLegacyJournalRetirementRelay()
      if (!device || !relay) {
        return null
      }
      const owner = `${device}:${consumer}`
      if (result) {
        await relay.settle(owner, result, notAccepting ? device : undefined)
        return null
      }
      if (notAccepting) {
        relay.backOff(device, notAccepting)
        return null
      }
      return relay.claim(device, owner)
    }
  }),
  defineMethod({
    name: 'runtime.clientEvents.unsubscribe',
    permission: 'workspace',
    params: ClientEventsUnsubscribeParams,
    handler: async (params, { runtime, connectionId }) => {
      const expectedPrefix = `runtime-client-events-${connectionId ?? 'inproc'}-`
      if (!params.subscriptionId.startsWith(expectedPrefix)) {
        return { unsubscribed: false }
      }
      runtime.cleanupSubscription(params.subscriptionId)
      return { unsubscribed: true }
    }
  })
]
