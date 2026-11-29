import { clientLayoutVisibility } from '../../../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import { createLandingGroupFrameProjection } from '../../workspace-client-views/landing-group-layout-projection'
import type { BrowserTabClientHost } from '../../../../../shared/browser/client-hosting/browser-tab-client-host'
import {
  readsGitGraph,
  createGitGraphFrameProjection
} from '../../workspace-client-views/git-graph-layout-projection'
// Paired desktops use layout read/stream/apply only when the server offers layout.intents.v1; mobile is excluded.

import {
  LayoutApplyParams,
  LayoutReportViewParams,
  LayoutSubscribeParams,
  LayoutUnsubscribeParams
} from '../../../../../shared/rpc-contract/workspace-layout/workspace-layout-params'
import { LayoutReopenHeldPanesParams } from '../../../../../shared/rpc-contract/workspace-layout/workspace-layout-held-panes-params'
import type { WorkspaceLayoutStreamFrame } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { defineMethod, defineStreamingMethod } from '../../core'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import { getAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import { listEnvironments } from '../../../../../shared/remote-runtime/host-store/runtime-environment-store'

let layoutSubscriptionSeq = 0

// Connection-owned keys prevent one subscriber from ending another's stream.
const layoutCleanupKey = (connectionId: string | undefined, subscriptionId: string): string =>
  `layout:${connectionId ?? 'local'}:${subscriptionId}`

export const WORKSPACE_LAYOUT_METHODS = [
  defineStreamingMethod({
    name: 'layout.subscribe',
    permission: 'workspace',
    params: LayoutSubscribeParams,
    handler: async (params, { runtime, connectionId, signal, clientCapabilities }, emitFrame) => {
      // Keep emitted frames checked against the client contract.
      const graph = readsGitGraph(clientCapabilities) ? null : createGitGraphFrameProjection()
      const landing = createLandingGroupFrameProjection(connectionId)
      const emit = (frame: WorkspaceLayoutStreamFrame): void =>
        emitFrame(landing(graph ? graph(frame) : frame))
      const keys = params?.workspaces
      const wanted = (key: string) => !Array.isArray(keys) || keys.includes(key)
      await new Promise<void>((resolve) => {
        const subscriptionId = `layout-${connectionId ?? 'inproc'}-${++layoutSubscriptionSeq}`
        const cleanupKey = layoutCleanupKey(connectionId, subscriptionId)
        const release = (): void => runtime.cleanupSubscription(cleanupKey)
        const { snapshot, seq, epoch, unsubscribe } = runtime.subscribeWorkspaceLayouts((event) => {
          if (event.type === 'records') {
            // Emit even unrelated events so subscriber positions stay gapless.
            emit({ ...event, workspaces: event.workspaces.filter((change) => wanted(change.key)) })
          } else if (wanted(event.key)) {
            emit(event)
          }
        })
        runtime.registerSubscriptionCleanup(
          cleanupKey,
          () => {
            unsubscribe()
            signal?.removeEventListener('abort', release)
            emit({ type: 'end' })
            resolve()
          },
          connectionId
        )
        signal?.addEventListener('abort', release, { once: true })
        emit({
          type: 'snapshot',
          subscriptionId,
          workspaces: snapshot.filter((entry) => wanted(entry.key)),
          seq,
          ...(epoch ? { epoch } : {})
        })
        if (signal?.aborted) {
          release()
        }
      })
    }
  }),
  defineMethod({
    name: 'layout.unsubscribe',
    permission: 'workspace',
    params: LayoutUnsubscribeParams,
    handler: async (params, { runtime, connectionId }) => {
      runtime.cleanupSubscription(layoutCleanupKey(connectionId, params.subscriptionId))
      return { unsubscribed: true }
    }
  }),
  defineMethod({
    name: 'layout.getRemoteSnapshots',
    permission: 'workspace',
    params: null,
    handler: async (_params, { runtime }) => {
      // Removed servers' saved snapshots must not seed views again.
      const known = new Set(
        (await listEnvironments(getAppEnvironment().getPath('userData'))).map(({ id }) => id)
      )
      return {
        snapshots: runtime.getRemoteLayoutSnapshots(known)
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
          savedAt: Date.now()
        }
      : undefined
  }
}

/** An empty group a client makes lands for that client view alone, never one it names. */
function withCallerLanding<T extends { type: string; landingFor?: string }>(
  command: T,
  connectionId: string | undefined
): T {
  if (command.type !== 'createEmptyGroup') {
    return command
  }
  const { landingFor: _named, ...rest } = command
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only landingFor changed.
  return (connectionId ? { ...rest, landingFor: connectionId } : rest) as T
}

/** Layout-owner builds only: main mints ids except those already drawn by the window (tabs and startup-split panes). */
export const LAYOUT_APPLY_METHODS = [
  defineLayoutWriteMethod({
    name: 'layout.apply',
    permission: 'workspace',
    params: LayoutApplyParams,
    handler: async (params, { runtime, clientCapabilities, pairedDeviceId, connectionId }) => {
      return runtime.applyLayoutCommand(
        withCallerLanding(withCallerClientHost(params.command, pairedDeviceId), connectionId),
        { visibility: clientLayoutVisibility(readsGitGraph(clientCapabilities), connectionId) }
      )
    }
  }),
  // Reopen held panes; main's frames, not the reply, show their start.
  defineMethod({
    name: 'layout.reopenHeldPanes',
    permission: 'workspace',
    params: LayoutReopenHeldPanesParams,
    handler: async (params, { runtime }) => runtime.reopenHeldTerminalPanes(params.panes)
  }),
  // The user's Start on panes held for a stopped WSL distro; main's frames show their start.
  defineMethod({
    name: 'layout.startWslHeldPanes',
    permission: 'workspace',
    params: LayoutReopenHeldPanesParams,
    handler: async (params, { runtime }) => runtime.startWslHeldTerminalPanes(params.panes)
  })
]

/** Layout-intents servers accept paired-desktop view reports to route CLI/phone file opens into the displayed group. */
export const LAYOUT_VIEW_REPORT_METHODS = [
  defineMethod({
    name: 'layout.reportView',
    permission: 'workspace',
    params: LayoutReportViewParams,
    handler: async (params, { runtime, connectionId, signal }) => {
      // Reports outlive calls and require connection-close cleanup, as sidebarInputs.reportView does.
      if (connectionId === undefined || signal?.aborted) {
        throw new Error('client_disconnected')
      }
      runtime.reportClientView(
        connectionId,
        params.activeGroupByWorkspace,
        params.viewByWorkspace,
        params.refresh === true
      )
      return { ok: true }
    }
  })
]
