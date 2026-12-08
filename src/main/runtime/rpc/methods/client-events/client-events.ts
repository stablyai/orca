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
import {
  getSecretRequestStore,
  phoneSecretRequestEvent,
  type SecretRequestStoreEvent
} from '../../../secrets/secret-request-store'
import { isCloudWorkspaceOrcad } from '../../../secrets/session-env-names'
import {
  AgentWorkspaceTracker,
  workspaceTeammateOf
} from '../../../../bots/team-share/agent-workspace-tracker'
import { callerTakesTabList } from '../../../session-tabs/person/person-workspace-target'
import { getLegacyJournalRetirementRelay } from '../../../../native-chat/agent-session-journal/journal-legacy-retirement-relay'
import {
  LEGACY_JOURNAL_DELETE_DIAGNOSTICS_CAPABILITY,
  LEGACY_JOURNAL_RETIREMENT_AVAILABLE,
  LEGACY_JOURNAL_RETIREMENT_CLIENT_CAPABILITY
} from '../../../../../shared/remote-runtime/protocol/legacy-journal-retirement-relay'
import type { RpcContext } from '../../core'
import type { BotNeedsYouCounts } from '../../../../../shared/bots/bot-change-scope'
import { needsLegacyBotCounts } from '../bots-list-facts'

function legacyJournalRetirementDevice(ctx: RpcContext): string | undefined {
  return ctx.clientKind === 'runtime' &&
    ctx.callerScope?.kind !== 'bot-share' &&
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
    legacy = runtime.botItems.needsYouCounts(counts.at, { legacy: true }).catch(() => null)
    legacyBotCounts.set(counts, legacy)
  }
  return legacy
}

export const CLIENT_EVENT_METHODS = [
  defineStreamingMethod({
    name: 'runtime.clientEvents.subscribe',
    permission: 'workspace',
    share: 'not-shared',
    params: ClientEventsSubscribeParams,
    handler: async (params, ctx, emit) => {
      const { runtime, connectionId, clientKind, pairedDeviceId, clientCapabilities } = ctx
      const teammate = workspaceTeammateOf(ctx)
      // Built before this stream listens, so its re-reads run ahead of the events they decide.
      const tracker = teammate ? new AgentWorkspaceTracker(runtime, teammate) : null
      await tracker?.ready()
      if (ctx.signal?.aborted) {
        tracker?.dispose()
        return
      }
      const deliver = tracker ? tracker.orderedClientEvents(emit) : emit
      // The lists this caller's own tabs are: a teammate's in their agent's Home, else the host's.
      const tabLists = (list: string) =>
        callerTakesTabList(runtime.bots.list(), list, ctx.callerScope)
      await new Promise<void>((resolve) => {
        const legacyNeedsYou = !tracker && needsLegacyBotCounts(ctx)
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
            // A teammate's own marks reach their streams alone (the tracker's decision), never the owner's.
            if (event.type === 'activityMarksChanged' && event.accountId && !tracker) {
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
                    deliver(legacy ? { ...notice, needsYou: legacy } : notice)
                  }
                })
                .catch((error: unknown) =>
                  console.warn('[bots] sending legacy bot counts failed', error)
                )
              return
            }
            deliver(event)
          },
          { consumesTerminalSideEffects: clientKind !== 'mobile', tabLists }
        )
        // The server asks only the owner's computers to host a page no one placed.
        const unregisterHostVolunteer =
          params.browserHostRequests === true &&
          ctx.callerScope?.kind !== 'bot-share' &&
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

        // Agent secret requests (secrets.requested): phones get status only.
        const emitSecretRequest = (event: SecretRequestStoreEvent): void =>
          emit(clientKind === 'mobile' ? phoneSecretRequestEvent(event) : event)
        // Only a cloud workspace's orcad takes secret requests; a shared bot's teammate never sees them.
        const secretRequests = isCloudWorkspaceOrcad() && !teammate ? getSecretRequestStore() : null
        const unsubscribeSecretRequests = secretRequests?.subscribe(emitSecretRequest)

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
            unsubscribeSecretRequests?.()
            tracker?.dispose()
            unsubscribeRetirement?.()
            emit({ type: 'end' })
            resolve()
          },
          connectionId
        )

        // Listen before snapshotting to close the subscribe race and replay sleep state missed during disconnect.
        // Requests made while no client was attached wait here until they expire.
        for (const event of secretRequests?.pendingEvents() ?? []) {
          emitSecretRequest(event)
        }
        for (const event of runtime.getTerminalSleepClientEventSnapshot?.() ?? []) {
          if (runtime.clientEventHeard(event, tabLists)) {
            deliver(event)
          }
        }
        for (const event of runtime.getNativeChatLaunchDraftResolutionClientEventSnapshot?.() ??
          []) {
          deliver(event)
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
            // The host's SSH targets are its own, as `sshStateChanged` is.
            sshStates: teammate ? [] : sshStates,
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
    share: 'not-shared',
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
      const claim = relay.claim(device, owner)
      if (
        !claim ||
        ctx.clientCapabilities?.includes(LEGACY_JOURNAL_DELETE_DIAGNOSTICS_CAPABILITY)
      ) {
        return claim
      }
      // Older desktops strictly validate the original event shape.
      const { delete_errno: _errno, delete_step: _step, ...event } = claim.event
      return { receipt: claim.receipt, event }
    }
  }),
  defineMethod({
    name: 'runtime.clientEvents.unsubscribe',
    permission: 'workspace',
    share: 'not-shared',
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
