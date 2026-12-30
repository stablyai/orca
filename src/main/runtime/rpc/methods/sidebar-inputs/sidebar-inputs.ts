import { defineMethod } from '../../core'
import { requireSwitchedOn } from '../../../construction/require-sidebar-inputs-enabled'
import { readRuntimeDesktopSidebarFacts } from '../../../sidebar-inputs/sidebar-inputs-feed-domains'
import { isHostOwnPhone } from '../../callers/host-own-phone'
import { SidebarInputsReadParams } from '../../../../../shared/sidebar-list/feed/sidebar-inputs-feed-contract'
import { SidebarSessionBeginParams } from '../../../../../shared/rpc-contract/client-ui/sidebar-session-params'
import { SetCollapsedParams } from '../../../../../shared/rpc-contract/workspaces/workspace-view-collapse-params'
import { setCollapsedSection } from '../../../client/settings/workspace-view-collapse-writes'
import { ClientWorkspaceViewParams } from '../../../../../shared/rpc-contract/client-ui/client-workspace-view-params'

// Registered only with ORCA_SIDEBAR_INPUTS=main, so the producers below always exist.

export const SIDEBAR_INPUT_METHODS = [
  defineMethod({
    name: 'sidebarInputs.activityFacts',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime }) =>
      requireSwitchedOn(runtime.parts.sidebar.sidebarFacts).getWorkspaceActivityFacts()
  }),
  defineMethod({
    name: 'sidebarInputs.desktopFacts',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime }) =>
      readRuntimeDesktopSidebarFacts(
        runtime.parts.host.requireStore(),
        await runtime.parts.host.readStoreInstallationId()
      )
  }),
  defineMethod({
    name: 'sidebarInputs.pairedServerRows',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime }) =>
      requireSwitchedOn(runtime.parts.sidebar.pairedServerRows).snapshot()
  }),
  defineMethod({
    name: 'sidebarInputs.workspaceRows',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime }) => {
      const rows = requireSwitchedOn(runtime.parts.sidebar.workspaceRows)
      // A one-shot read covers every scan asked for before it, as the fresh listing it replaced did.
      await rows.settled()
      return rows.snapshot() ?? { revision: rows.revision.value, rows: {} }
    }
  }),
  defineMethod({
    name: 'sidebarInputs.reviewFacts',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime }) =>
      requireSwitchedOn(runtime.parts.sidebar.sidebarFacts).getWorkspaceReviewFacts()
  }),
  defineMethod({
    name: 'sidebarInputs.temporal',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime }) =>
      requireSwitchedOn(runtime.parts.sidebar.sidebarFacts).getSidebarTemporalSnapshot()
  }),
  defineMethod({
    name: 'sidebarInputs.read',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: SidebarInputsReadParams,
    // Serve only this host's window/own phone; delegated phones use their desktop feed, while other desktops/web build their own.
    handler: async (params, context) => {
      const feed = requireSwitchedOn(context.runtime.parts.sidebar.sidebarInputsFeed)
      const { connectionId } = context
      const ownView = isHostOwnPhone(context) || context.caller?.kind === 'desktop'
      if (!ownView || connectionId === undefined) {
        throw Object.assign(
          new Error('Only this host’s own window and phone read its sidebar feed.'),
          {
            code: 'forbidden'
          }
        )
      }
      // A connection already closed has run its cleanups; subscribing it now would never release.
      if (context.signal?.aborted) {
        throw new Error('client_disconnected')
      }
      // Subscribed from a connection's first read until it closes.
      if (feed.acquire(connectionId)) {
        context.runtime.parts.events.subscriptions.register(
          `sidebar-inputs-feed-${connectionId}`,
          () => feed.release(connectionId),
          connectionId
        )
      }
      return feed.read(params)
    }
  }),
  defineMethod({
    name: 'sidebarSession.begin',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SidebarSessionBeginParams,
    handler: async ({ sessionId }, { runtime }) => {
      requireSwitchedOn(runtime.parts.sidebar.sidebarFacts).beginSidebarListSession(sessionId)
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'sidebarInputs.workspaceCreations',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime }) =>
      requireSwitchedOn(runtime.parts.workspaces.workspaceLifecycle).creationsSnapshot()
  }),
  defineMethod({
    name: 'sidebarInputs.reportView',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ClientWorkspaceViewParams,
    // What a client window shows, so this host raises no unread flag on it; held until it closes.
    handler: async (params, { runtime, connectionId, windowKey, signal }) => {
      const viewers = requireSwitchedOn(runtime.parts.sidebar.sidebarFacts).workspaceViewers
      // A view outlives the call, so it needs a connection whose close drops it.
      if (connectionId === undefined || signal?.aborted) {
        throw new Error('client_disconnected')
      }
      if (viewers.reportClientView(connectionId, params, windowKey)) {
        runtime.parts.events.subscriptions.register(
          `sidebar-view-${connectionId}`,
          () => viewers.dropClient(connectionId),
          connectionId
        )
      }
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'ui.setCollapsed',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: SetCollapsedParams,
    // Match ui.set callers because collapsedGroups is a shared-view preference.
    handler: (params, { runtime }) =>
      setCollapsedSection(
        runtime.parts.commands,
        requireSwitchedOn(runtime.parts.sidebar.collapseWriteOrder),
        params
      )
  })
]
