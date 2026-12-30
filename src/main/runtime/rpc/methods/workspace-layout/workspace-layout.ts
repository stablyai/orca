import {
  withoutGitGraph,
  type LayoutClientVisibility
} from '../../../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import {
  DESKTOP_TAB_KEPT_AT,
  type BrowserTabClientHost
} from '../../../../../shared/browser/client-hosting/browser-tab-client-host'
import {
  readsGitGraph,
  createGitGraphFrameProjection
} from '../../workspace-client-views/git-graph-layout-projection'
// Paired desktops use layout read/stream/apply only when the server offers layout.intents.v1; mobile is excluded.

import {
  LayoutApplyParams,
  LayoutDraftHoldParams,
  LayoutReportViewParams,
  LayoutSubscribeParams,
  LayoutUnsubscribeParams
} from '../../../../../shared/rpc-contract/workspace-layout/workspace-layout-params'
import { LayoutReopenHeldPanesParams } from '../../../../../shared/rpc-contract/workspace-layout/workspace-layout-held-panes-params'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '#shared/workspace/identity/workspace-scope'
import type {
  WorkspaceLayoutStreamEvent,
  WorkspaceLayoutStreamFrame
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { defineMethod, defineStreamingMethod } from '../../core'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import { getAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import { listEnvironments } from '../../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { openTeammateLayoutStream } from '../../../../bots/team-share/teammate-layout-stream'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { MEMBER_FILTERED, MEMBER_OWN } from '../../callers/rpc-method-callers'

let layoutSubscriptionSeq = 0

// Connection-owned keys prevent one subscriber from ending another's stream.
const layoutCleanupKey = (connectionId: string | undefined, subscriptionId: string): string =>
  `layout:${connectionId ?? 'local'}:${subscriptionId}`

export const WORKSPACE_LAYOUT_METHODS = [
  defineMethod({
    name: 'layout.draftHold',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: LayoutDraftHoldParams,
    handler: async (params, { runtime, pairedDeviceId, callerScope }) => {
      if (
        !pairedDeviceId ||
        (callerScope && callerScope.kind !== 'runtime-paired' && callerScope.kind !== 'owner')
      ) {
        throw new Error('forbidden')
      }
      const { changeDraftHold } = await import('../../../../workspaces/removal/desktop-draft-hold')
      return changeDraftHold(runtime, pairedDeviceId, params)
    }
  }),
  defineStreamingMethod({
    name: 'layout.subscribe',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: MEMBER_FILTERED },
    params: LayoutSubscribeParams,
    handler: async (params, context, emitFrame) => {
      const { runtime, connectionId, windowKey, signal, clientCapabilities, pairedDeviceId } =
        context
      let beforeDelivery: ((ids: readonly string[]) => Promise<void>) | undefined
      if (pairedDeviceId && context.clientKind !== 'mobile' && !params?.draftHolds) {
        const { profileDraftHolds } = await import('../../../../workspaces/removal/guarded-cleanup')
        const directory = runtime.parts.host.requireStore().getProfileStorageDirectory()
        if (directory) {
          beforeDelivery = (ids) => profileDraftHolds(directory).noteLegacyDesktop(ids)
        }
      }
      const { layout } = runtime.parts
      // Local and paired views depend on the restored window claims.
      if (windowKey !== undefined || connectionId !== undefined) {
        await runtime.parts.window.windowOwnership.ready
        if (signal?.aborted) {
          emitFrame({ type: 'end' })
          return
        }
      }
      // Keep emitted frames checked against the client contract.
      const hiddenKinds = new Set<'git-graph' | 'pull-request'>()
      if (!readsGitGraph(clientCapabilities)) {
        hiddenKinds.add('git-graph')
      }
      if (pairedDeviceId != null) {
        hiddenKinds.add('pull-request')
      }
      const project = hiddenKinds.size > 0 ? createGitGraphFrameProjection(hiddenKinds) : null
      let delivery = Promise.resolve()
      let failed = false
      let failStream: ((error: unknown) => void) | undefined
      const emit = (frame: WorkspaceLayoutStreamFrame): void => {
        const outgoing = project ? project(frame) : frame
        if (!beforeDelivery) {
          emitFrame(outgoing)
          return
        }
        if (failed) {
          return
        }
        const rows =
          frame.type === 'workspace'
            ? [frame]
            : frame.type === 'snapshot' || frame.type === 'records'
              ? frame.workspaces
              : []
        const persist = beforeDelivery(
          rows.map((row) => normalizeWorkspaceSessionKeyToWorkspaceId(row.key))
        )
        // Observe each write immediately, even when earlier frames are still queued.
        delivery = Promise.all([delivery, persist])
          .then(() => {
            if (!failed && !signal?.aborted) {
              emitFrame(outgoing)
            }
          })
          .catch((error: unknown) => {
            if (!failed) {
              failed = true
              failStream?.(error)
            }
          })
      }
      const keys = params?.workspaces
      const wanted = (key: string) => !Array.isArray(keys) || keys.includes(key)
      const remoteEnvId = params?.environmentId
      if (remoteEnvId !== undefined) {
        if (windowKey === undefined) {
          throw new Error('forbidden')
        }
        const remote = layout.remoteServerLayouts
        await remote.partitions.ready()
        if (signal?.aborted) {
          emit({ type: 'end' })
          return
        }
        let refusedCode: string | null = null
        await new Promise<void>((resolve) => {
          const subscriptionId = `layout-remote-${++layoutSubscriptionSeq}`
          const cleanupKey = layoutCleanupKey(connectionId, subscriptionId)
          const release = (): void => runtime.parts.events.subscriptions.cleanup(cleanupKey)
          let ended = false
          const forward = (frame: WorkspaceLayoutStreamFrame): void => {
            if (frame.type === 'end') {
              ended = true
              release()
              return
            }
            emit(frame)
          }
          const sub = remote.subscribeForWindow({
            environmentId: remoteEnvId,
            subscriptionId,
            windowKey,
            wanted,
            emit: forward,
            ...(params?.refresh === true ? { refresh: true } : {}),
            onRefused: (code) => {
              refusedCode = code
              ended = true
              release()
            }
          })
          if (ended) {
            sub.unsubscribe()
            if (refusedCode === null) {
              emit({ type: 'end' })
            }
            resolve()
            return
          }
          runtime.parts.events.subscriptions.register(
            cleanupKey,
            () => {
              sub.unsubscribe()
              signal?.removeEventListener('abort', release)
              if (refusedCode === null) {
                emit({ type: 'end' })
              }
              resolve()
            },
            connectionId
          )
          signal?.addEventListener('abort', release, { once: true })
          if (signal?.aborted) {
            release()
          }
        })
        if (refusedCode !== null) {
          throw new Error(refusedCode)
        }
        return
      }
      // A workspace teammate's frames carry only the agent's workspaces, its home per person.
      const teammate = await openTeammateLayoutStream(context)
      await new Promise<void>((resolve, reject) => {
        const subscriptionId = `layout-${connectionId ?? 'inproc'}-${++layoutSubscriptionSeq}`
        const cleanupKey = layoutCleanupKey(connectionId, subscriptionId)
        const release = (): void => runtime.parts.events.subscriptions.cleanup(cleanupKey)
        failStream = (error) => {
          reject(error)
          release()
        }
        const forward = (event: WorkspaceLayoutStreamEvent): void => {
          if (event.type === 'records') {
            // Emit even unrelated events so subscriber positions stay gapless.
            emit({ ...event, workspaces: event.workspaces.filter((change) => wanted(change.key)) })
          } else if (wanted(event.key)) {
            emit(event)
          }
        }
        const subscribed =
          windowKey !== undefined
            ? layout.subscribeWorkspaceLayoutsForWindow(windowKey, (event) => emit(event), wanted)
            : layout.subscribeWorkspaceLayouts(
                (event) => (teammate ? teammate.event(event, forward) : forward(event)),
                connectionId !== undefined ? { remote: true, onInvalidated: release } : undefined
              )
        const { seq, epoch, unsubscribe } = subscribed
        const snapshot = teammate ? teammate.snapshot(subscribed.snapshot) : subscribed.snapshot
        if (windowKey !== undefined) {
          layout.noteWindowLayoutSubscriptionOpened(windowKey)
        }
        runtime.parts.events.subscriptions.register(
          cleanupKey,
          () => {
            unsubscribe()
            if (windowKey !== undefined) {
              layout.noteWindowLayoutSubscriptionClosed(windowKey)
            }
            signal?.removeEventListener('abort', release)
            emit({ type: 'end' })
            if (beforeDelivery) {
              void delivery.then(resolve, reject)
            } else {
              resolve()
            }
          },
          connectionId
        )
        signal?.addEventListener('abort', release, { once: true })
        emit({
          type: 'snapshot',
          subscriptionId,
          workspaces:
            windowKey !== undefined ? snapshot : snapshot.filter((entry) => wanted(entry.key)),
          seq,
          ...(epoch ? { epoch } : {})
        })
        if (signal?.aborted) {
          release()
        }
      }).finally(() => teammate?.dispose())
    }
  }),
  defineMethod({
    name: 'layout.unsubscribe',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: MEMBER_OWN },
    params: LayoutUnsubscribeParams,
    handler: async (params, { runtime, connectionId }) => {
      runtime.parts.events.subscriptions.cleanup(
        layoutCleanupKey(connectionId, params.subscriptionId)
      )
      return { unsubscribed: true }
    }
  }),
  defineMethod({
    name: 'layout.getRemoteSnapshots',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime }) => {
      // Removed servers' saved snapshots must not seed views again.
      const known = new Set(
        (await listEnvironments(getAppEnvironment().getPath('userData'))).map(({ id }) => id)
      )
      return {
        snapshots: runtime.parts.layout.getRemoteLayoutSnapshots(known)
      }
    }
  })
]

/** A browser tab a caller names as its own is only ever that paired desktop's own tab. */
function withCallerClientHost<T extends { type: string; clientHost?: BrowserTabClientHost }>(
  command: T,
  pairedDeviceId?: string
): T {
  if (command.type !== 'openBrowserTab' || !command.clientHost) {
    return command
  }
  return {
    ...command,
    clientHost: pairedDeviceId
      ? {
          browserHostClientId: command.clientHost.browserHostClientId,
          pairedDeviceId,
          desktopOnly: true,
          savedAt: DESKTOP_TAB_KEPT_AT
        }
      : undefined
  }
}

/** Main mints ids except those already drawn by the window (tabs and startup-split panes). */
export const LAYOUT_APPLY_METHODS = [
  defineLayoutWriteMethod({
    name: 'layout.apply',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: LayoutApplyParams,
    handler: async (params, context): Promise<RpcResultByMethod['layout.apply']> => {
      const { runtime, clientCapabilities, pairedDeviceId, windowKey } = context
      const { command } = params
      // Two title syncs that pick different sessions for a tab would overwrite each other forever.
      if (
        pairedDeviceId != null &&
        command.type === 'renameTab' &&
        command.kind === 'aiVault' &&
        runtime.parts.tabs.sessionTitles.windowNamesTabsOf(command.workspace)
      ) {
        return { ok: true, result: {} }
      }
      const hidesGraph = !readsGitGraph(clientCapabilities)
      const hidesPr = pairedDeviceId != null
      const visibility: LayoutClientVisibility | undefined =
        hidesGraph && hidesPr
          ? { tab: (tab) => tab.kind !== 'git-graph' && tab.kind !== 'pull-request' }
          : hidesGraph
            ? withoutGitGraph
            : hidesPr
              ? { tab: (tab) => tab.kind !== 'pull-request' }
              : undefined
      return runtime.parts.layout.splitWorkspaces.applyClient(
        withCallerClientHost(command, pairedDeviceId),
        windowKey,
        visibility,
        params.durable === true,
        windowKey === undefined &&
          context.clientKind === 'runtime' &&
          context.caller?.kind === 'paired-device' &&
          !context.plugin
      )
    }
  }),
  // Reopen held panes; main's frames, not the reply, show their start.
  defineMethod({
    name: 'layout.reopenHeldPanes',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: LayoutReopenHeldPanesParams,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['layout.reopenHeldPanes']> =>
      runtime.parts.restoredPanes.reopenHeldTerminalPanes(params.panes)
  }),
  // The user's Start on panes held for a stopped WSL distro; main's frames show their start.
  defineMethod({
    name: 'layout.startWslHeldPanes',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: LayoutReopenHeldPanesParams,
    handler: async (params, { runtime }) =>
      runtime.parts.restarts.startWslHeldTerminalPanes(params.panes)
  })
]

/** Layout-intents servers accept paired-desktop view reports to route CLI/phone file opens into the displayed group. */
export const LAYOUT_VIEW_REPORT_METHODS = [
  defineMethod({
    name: 'layout.reportView',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: LayoutReportViewParams,
    handler: async (params, { runtime, connectionId, signal }) => {
      // Reports outlive calls and require connection-close cleanup, as sidebarInputs.reportView does.
      if (connectionId === undefined || signal?.aborted) {
        throw new Error('client_disconnected')
      }
      runtime.parts.tabEdits.reportClientView(
        connectionId,
        params.activeGroupByWorkspace,
        params.viewByWorkspace,
        params.refresh === true,
        params.viewId,
        params.closed === true,
        params.liveViewIds
      )
      return { ok: true }
    }
  })
]
