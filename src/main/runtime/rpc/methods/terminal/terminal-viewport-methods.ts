import { defineMethod } from '../../core'
import { TerminalHandle } from '#shared/rpc-contract/terminal/terminal-unary-params'
import {
  TerminalSetAutoRestoreFit,
  TerminalSetDisplayMode,
  TerminalUnsubscribe,
  TerminalUpdateViewport
} from '#shared/rpc-contract/terminal/terminal-viewport-schemas-params'
import { canonicalMobileViewportClient } from './terminal-input-delivery'
import { updateViewportForClient } from './terminal-viewport-update'
import { TerminalGetAutoRestoreFitParams } from '#shared/rpc-contract/terminal/terminal-viewport-methods-params'
import { TerminalAckOutput } from '#shared/rpc-contract/terminal/terminal-stream-params'
import { acknowledgeTerminalStreamOutput } from './terminal-stream-tokens'

export const TERMINAL_VIEWPORT_METHODS_BEFORE_STREAMS = [
  defineMethod({
    name: 'terminal.setDisplayMode',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalSetDisplayMode,
    handler: async (params, { runtime, pairedDeviceId }) => {
      // Reject stale handles before changing the wrong PTY's display mode or viewport (#7718).
      const leaf = runtime.parts.records.resolveLiveLeafForHandle(params.terminal)
      if (!leaf?.ptyId) {
        throw new Error('no_connected_pty')
      }
      const client = canonicalMobileViewportClient(params.client, pairedDeviceId)
      // Late-bind desktop subscriber viewport so auto mode still phone-fits.
      if (params.viewport && client?.id) {
        runtime.parts.views.updateMobileSubscriberViewport(leaf.ptyId, client.id, params.viewport)
      }
      if (client && client.type === 'mobile' && params.mode !== 'desktop') {
        runtime.parts.views.markMobileActor(leaf.ptyId, client.id)
      }
      runtime.parts.views.setMobileDisplayMode(leaf.ptyId, params.mode)
      await runtime.parts.views.applyMobileDisplayMode(leaf.ptyId)
      return { mode: params.mode, seq: runtime.parts.views.getLayout(leaf.ptyId)?.seq }
    }
  }),
  defineMethod({
    name: 'terminal.restoreFit',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalHandle,
    handler: async (params, { runtime }) => {
      // Reject stale handles before reclaiming the wrong PTY to desktop size (#7718).
      const leaf = runtime.parts.records.resolveLiveLeafForHandle(params.terminal)
      if (!leaf?.ptyId) {
        throw new Error('no_connected_pty')
      }
      return { restored: await runtime.parts.views.reclaimTerminalForDesktop(leaf.ptyId) }
    }
  }),
  defineMethod({
    name: 'terminal.getDisplayMode',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalHandle,
    handler: async (params, { runtime }) => {
      const leaf = runtime.parts.records.resolveLeafForHandle(params.terminal)
      const mode = leaf?.ptyId ? runtime.parts.views.getMobileDisplayMode(leaf.ptyId) : 'auto'
      const isPhoneFitted = leaf?.ptyId
        ? runtime.parts.views.isMobileSubscriberActive(leaf.ptyId)
        : false
      return { mode, isPhoneFitted }
    }
  }),
  defineMethod({
    name: 'terminal.updateViewport',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalUpdateViewport,
    handler: async (params, { runtime, pairedDeviceId }) => {
      // Reject stale handles before writing the wrong PTY's viewport (#7718).
      const leaf = runtime.parts.records.resolveLiveLeafForHandle(params.terminal)
      if (!leaf?.ptyId) {
        throw new Error('no_connected_pty')
      }
      const client = canonicalMobileViewportClient(params.client, pairedDeviceId) ?? params.client
      const viewportUpdate = await updateViewportForClient(
        runtime,
        leaf.ptyId,
        `viewport:${client.id}`,
        client,
        params.viewport,
        'mobile',
        // One-shot RPC owns no disconnect cleanup; refresh an existing stream floor only.
        'refresh',
        params.claim === true
      )
      return { ...viewportUpdate, seq: runtime.parts.views.getLayout(leaf.ptyId)?.seq }
    }
  })
]

export const TERMINAL_VIEWPORT_METHODS_AFTER_STREAMS = [
  defineMethod({
    name: 'terminal.unsubscribe',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'own', hostWindow: 'none' } },
    params: TerminalUnsubscribe,
    handler: async (params, { runtime, connectionId, subscriptionRegistrationVersion }) => {
      if (params.requestId !== undefined) {
        // Unknown requests cannot fall back to a slot that may hold a newer stream.
        runtime.parts.events.subscriptions.releaseByRequest(connectionId, params.requestId, true)
        return { unsubscribed: true }
      }
      // COMPAT(terminal request-addressed unsubscribe): slot path for phones that predate `requestId`.
      // Fence both socket replacement and a newer subscription on the same socket.
      let unsubscribed = runtime.parts.events.subscriptions.cleanupIfOwnedByConnection(
        params.subscriptionId,
        connectionId,
        subscriptionRegistrationVersion,
        true
      )
      // Older builds use bare-handle ids; try reconstructed client keys too. AND actual teardown results: missing ids are not refusals.
      if (params.client && !params.subscriptionId.includes(':')) {
        unsubscribed =
          runtime.parts.events.subscriptions.cleanupIfOwnedByConnection(
            `${params.subscriptionId}:${params.client.id}`,
            connectionId,
            subscriptionRegistrationVersion,
            true
          ) && unsubscribed
      }
      return { unsubscribed }
    }
  }),
  defineMethod({
    name: 'terminal.getAutoRestoreFit',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: TerminalGetAutoRestoreFitParams,
    handler: async (_params, { runtime }) => ({
      ms: runtime.parts.views.getMobileAutoRestoreFitMs()
    })
  }),
  defineMethod({
    name: 'terminal.setAutoRestoreFit',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: TerminalSetAutoRestoreFit,
    handler: async (params, { runtime }) => ({
      ms: runtime.parts.views.setMobileAutoRestoreFitMs(params.ms)
    })
  }),
  defineMethod({
    name: 'terminal.ackOutput',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'own', hostWindow: 'none' } },
    params: TerminalAckOutput,
    // Late acks for an ended stream are normal; report them instead of failing the request.
    handler: async (params, { pairedDeviceId }) => ({
      credited: acknowledgeTerminalStreamOutput(params.streamToken, pairedDeviceId, params.units)
    })
  })
]
