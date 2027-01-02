import { isDeepStrictEqual } from 'node:util'
import { readCreatedWorkspaceLaunch } from '../../../../agent-launch/agent-launch-created-workspace'
import { getExplicitWorktreeIdSelector } from '../../../workspaces/catalog/runtime-worktree-selection'
import { worktreeIdentityKey, worktreeIdsEqual } from '#shared/worktree/id'
import { defineMethod, defineStreamingMethod } from '../../core'
import { SessionTabListRead } from '#shared/rpc-contract/session-tabs/session-tabs-schemas-params'
import { SessionTabsSubscribeAllParams } from '#shared/rpc-contract/session-tabs/session-tabs-params'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { unreadVerdictClient } from '../../../../bots/team-share/teammate-rules'
import { SESSION_TAB_CLOSE_METHODS } from './session-tab-close-methods'
import {
  listSessionTabsInventory,
  projectSessionTabsForClient,
  subscribeSessionTabsInventory
} from './session-tabs-inventory'
import { SESSION_TAB_MARKDOWN_METHODS } from './session-tab-markdown-methods'
import { SESSION_TAB_MUTATION_METHODS } from './session-tab-mutation-methods'
import { SESSION_TAB_SHELL_CHOICE_METHODS } from './session-tab-shell-choice-methods'
import { SESSION_TAB_CREATE_TERMINAL_METHOD } from './session-tab-create-terminal-method'
import { SESSION_TAB_LIST_METHOD } from './session-tab-list-method'
import {
  SESSION_TAB_PHONE_PICK_METHOD,
  SESSION_TAB_RECORD_DESKTOP_PICK_METHOD
} from './session-tab-phone-pick-method'
import { createSessionTabsRetirementProofDelta } from './session-tabs-retirement-proof-delta'
import { createSessionTabsSenderDelta } from './session-tabs-sender-delta'
import { MOBILE_BRIDGE_STREAM_EVENT_PAYLOAD_BUDGET_BYTES } from '#shared/mobile-bridge/mobile-bridge-frame-bytes'
import { resolveSessionTabUnread, sessionTabsShowAnyPane } from './session-tab-unread-projection'
import { prepareStructuredTabsIfSupported } from './structured-session-tab-restore'
import { createSessionTabsTabDeltaEncoder } from '#shared/remote-runtime/session-graph/session-tabs-tab-delta'
import {
  SESSION_TABS_UNSUBSCRIBE_METHOD,
  SESSION_TABS_UNSUBSCRIBE_ALL_METHOD
} from './session-tabs-unsubscribe'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '#shared/sidebar-list/feed/sidebar-inputs-switch'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { MEMBER_FILTERED, MEMBER_SCOPED } from '../../callers/rpc-method-callers'

export const SESSION_TAB_METHODS = [
  SESSION_TAB_LIST_METHOD,
  SESSION_TAB_PHONE_PICK_METHOD,
  SESSION_TAB_RECORD_DESKTOP_PICK_METHOD,
  defineMethod({
    name: 'session.tabs.listAll',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: MEMBER_FILTERED },
    params: null,
    handler: async (_params, context): Promise<RpcResultByMethod['session.tabs.listAll']> => {
      await prepareStructuredTabsIfSupported(context)
      return listSessionTabsInventory(context)
    }
  }),
  ...SESSION_TAB_MUTATION_METHODS,
  ...SESSION_TAB_CLOSE_METHODS,
  ...SESSION_TAB_SHELL_CHOICE_METHODS,
  SESSION_TAB_CREATE_TERMINAL_METHOD,
  defineStreamingMethod({
    name: 'session.tabs.subscribe',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: SessionTabListRead,
    handler: async (params, context, emit) => {
      const {
        runtime,
        connectionId,
        requestId,
        pairedDeviceId,
        clientKind,
        clientCapabilities,
        capabilitySource,
        signal,
        callerScope
      } = context
      // A watcher of another person's list: their frames as they are, with no device's pick laid
      // over them, no phone-session hold and no page observation; watching writes nothing.
      const watching = params.person
      const navigationId = watching ? undefined : pairedDeviceId
      const unreadClient = unreadVerdictClient(callerScope, clientKind, watching !== undefined)
      const observation = Symbol('session-tabs-stream')
      let subscriptionId: string | null = null
      let released = false
      let endOnRelease = true
      let stopListening = (): void => {}
      let stopReprojecting = (): void => {}
      // Safe without a version check: any other release of this key runs our cleanup first, which latches `released`.
      const release = (): void => {
        if (!released && subscriptionId) {
          runtime.parts.events.subscriptions.cleanup(subscriptionId)
        } else {
          released = true
          stopReprojecting()
          signal?.removeEventListener('abort', release)
        }
      }
      const register = (worktreeId: string): void => {
        // Accept unsubscribe under the resolved spelling learned from snapshots.
        const cleanupPrefix = `session.tabs:${connectionId ?? 'local'}:${worktreeIdentityKey(worktreeId)}`
        // Include RPC id: multiple same-worktree streams can share one socket without evicting each other.
        subscriptionId = requestId ? `${cleanupPrefix}:${requestId}` : cleanupPrefix
        // Switch point: a phone holding the workspace's session open is looking at it.
        const closePhoneSession =
          ORCA_SIDEBAR_INPUTS_IS_MAIN && clientKind === 'mobile' && !watching
            ? runtime.parts.sidebar.sidebarFacts?.readAndHoldPhoneSession(worktreeId, callerScope)
            : undefined
        runtime.parts.events.subscriptions.register(
          subscriptionId,
          () => {
            if (released) {
              return
            }
            released = true
            closePhoneSession?.()
            signal?.removeEventListener('abort', release)
            stopListening()
            runtime.parts.tabs.forgetClientHostedPageObservation(navigationId, observation)
            stopReprojecting()
            if (endOnRelease) {
              emit({ type: 'end' })
            }
          },
          connectionId
        )
        if (signal?.aborted) {
          release()
        } else {
          signal?.addEventListener('abort', release, { once: true })
        }
      }
      let currentSnapshot: RuntimeMobileSessionTabsResult | undefined
      const proofDelta = createSessionTabsRetirementProofDelta(clientCapabilities)
      const senderDelta = createSessionTabsSenderDelta(
        clientKind === 'mobile' ? MOBILE_BRIDGE_STREAM_EVENT_PAYLOAD_BUDGET_BYTES : undefined
      )
      const tabDelta = createSessionTabsTabDeltaEncoder(clientCapabilities)
      const projectBase = (
        snapshot: NonNullable<typeof currentSnapshot>,
        capabilities = capabilitySource?.current ?? clientCapabilities
      ) =>
        projectSessionTabsForClient(
          snapshot,
          clientKind,
          capabilities,
          runtime.parts.browser,
          !!watching
        )
      const project = (
        snapshot: NonNullable<typeof currentSnapshot>,
        capabilities = capabilitySource?.current ?? clientCapabilities
      ) => {
        const resolved = resolveSessionTabUnread(runtime, snapshot, unreadClient)
        return {
          snapshot: resolved.apply(projectBase(snapshot, capabilities)),
          unreadMarks: resolved.unreadMarks
        }
      }
      let sentUnreadMarks = ''
      const emitSnapshot = (
        {
          snapshot: projected,
          unreadMarks
        }: { snapshot: NonNullable<typeof currentSnapshot>; unreadMarks: string },
        type: 'snapshot' | 'updated'
      ): void => {
        if (released) {
          return
        }
        sentUnreadMarks = unreadMarks
        const launch = readCreatedWorkspaceLaunch(runtime, projected.worktree)
        const launchAware = launch ? { ...projected, initialSurfaceLaunch: launch } : projected
        const encoded =
          type === 'snapshot'
            ? tabDelta.full(proofDelta(launchAware))
            : tabDelta.update(proofDelta(launchAware))
        emit(senderDelta.applyFrame({ type, ...encoded }))
        if (!released && !watching) {
          runtime.parts.tabs.observeClientHostedPageSnapshots(
            [projected],
            pairedDeviceId,
            observation
          )
        }
      }
      const stopObservingCapabilities =
        capabilitySource?.observe((previous) => {
          if (!released && currentSnapshot) {
            const projected = project(currentSnapshot)
            // The last frame was projected with the previous set; a change it ignores sends nothing.
            if (
              !isDeepStrictEqual(projected.snapshot, project(currentSnapshot, previous).snapshot)
            ) {
              emitSnapshot(projected, 'updated')
            }
          }
        }) ?? (() => {})
      // Verdicts move on every agent step; project and re-send only when this workspace's unread tabs change.
      const stopObservingVerdicts =
        unreadClient === 'mobile'
          ? runtime.parts.events.agentList.subscribe((paneKeys) => {
              if (
                released ||
                !currentSnapshot ||
                (paneKeys !== null && !sessionTabsShowAnyPane(currentSnapshot, paneKeys))
              ) {
                return
              }
              const resolved = resolveSessionTabUnread(runtime, currentSnapshot, unreadClient)
              if (resolved.unreadMarks !== sentUnreadMarks) {
                emitSnapshot(
                  {
                    snapshot: resolved.apply(projectBase(currentSnapshot)),
                    unreadMarks: resolved.unreadMarks
                  },
                  'updated'
                )
              }
            })
          : () => {}
      stopReprojecting = () => {
        stopObservingCapabilities()
        stopObservingVerdicts()
      }
      signal?.addEventListener('abort', release, { once: true })
      if (signal?.aborted) {
        release()
        return
      }
      // Register before awaits so unsubscribe finds setup; id: selectors provide identity immediately.
      const explicitWorktreeId = getExplicitWorktreeIdSelector(params.worktree)
      if (explicitWorktreeId) {
        register(explicitWorktreeId)
      }
      try {
        await prepareStructuredTabsIfSupported({ runtime, clientKind, clientCapabilities })
        if (released) {
          return
        }
        const viewed = watching
          ? await runtime.parts.tabs.clientTabLists.readViewed(params.worktree, watching)
          : null
        const initial =
          viewed?.frame ??
          (await runtime.parts.tabs.listMobileSessionTabs(params.worktree, pairedDeviceId))
        if (released) {
          return
        }
        if (!subscriptionId) {
          register(initial.worktree)
          if (released) {
            return
          }
        }
        let subscribedWorktree = initial.worktree
        currentSnapshot = initial
        emitSnapshot(project(initial), 'snapshot')
        if (released) {
          return
        }
        const acceptsWorktree = (worktree: string): boolean => {
          if (released) {
            return false
          }
          if (worktree !== subscribedWorktree && worktreeIdsEqual(worktree, subscribedWorktree)) {
            // Subscribe can precede publication of the host's stored spelling.
            try {
              subscribedWorktree =
                runtime.parts.catalog.getExplicitSessionWorktreeIdSelector(
                  `id:${initial.worktree}`
                ) ?? subscribedWorktree
            } catch {
              // An ambiguous alias cannot authorize switching to either session.
              return false
            }
          }
          return worktree === subscribedWorktree
        }
        stopListening = runtime.parts.tabs.onMobileSessionTabsChanged(
          (snapshot) => {
            if (released) {
              return
            }
            // Keep one stream spelling because clients index frames by worktree.
            const streamSnapshot =
              snapshot.worktree === initial.worktree
                ? snapshot
                : { ...snapshot, worktree: initial.worktree }
            const { navigationIntent: _intent, ...retained } = streamSnapshot
            currentSnapshot = retained
            emitSnapshot(project(streamSnapshot), 'updated')
          },
          navigationId,
          clientKind,
          { observation: 'caller', acceptsWorktree, ...(viewed ? { list: viewed.list } : {}) }
        )
      } catch (error) {
        // A stream already ended by its release must not also report an error.
        if (released) {
          return
        }
        endOnRelease = false
        release()
        throw error
      }
    }
  }),
  SESSION_TABS_UNSUBSCRIBE_METHOD,
  defineStreamingMethod({
    name: 'session.tabs.subscribeAll',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: MEMBER_FILTERED },
    params: SessionTabsSubscribeAllParams,
    handler: (params, context, emit) => subscribeSessionTabsInventory(context, emit, params?.scope)
  }),
  SESSION_TABS_UNSUBSCRIBE_ALL_METHOD,
  ...SESSION_TAB_MARKDOWN_METHODS
]
