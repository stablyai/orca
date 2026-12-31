import { typedByOf } from '../../callers/rpc-caller-typed-by'
import { canonicalMobileViewportClient } from './terminal-input-delivery'
import { remoteTerminalViewer } from './terminal-remote-viewer'
import { defineStreamingMethod } from '../../core'
import { TerminalSubscribe } from '#shared/rpc-contract/terminal/terminal-stream-params'
import { isTerminalReadPayloadIncomplete } from './terminal-stream-replay'
import { runTerminalBinarySubscription } from './terminal-subscribe-binary'
import {
  runTerminalJsonSubscription,
  runTerminalLeaseSubscription
} from './terminal-subscribe-json-and-lease'
import type { TerminalSubscriptionArgs } from './terminal-subscribe-types'
import { registerTerminalSubscription } from './terminal-subscription-registration'
import { recordMobileViewOpened } from '../../../../telemetry/mobile-client-telemetry'
import { desktopBrowserBridgeRequesterPeerKey } from '../../../desktop-browser-bridge/desktop-browser-bridge-requester'

export const TERMINAL_SUBSCRIBE_METHODS = [
  defineStreamingMethod({
    name: 'terminal.subscribe',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalSubscribe,
    handler: async (params, context, emit) => {
      const {
        runtime,
        connectionId,
        requestId,
        sendBinary,
        registerBinaryStreamHandler,
        signal,
        clientKind,
        pairedDeviceId,
        clientId: viewerDeviceId,
        clientCapabilities
      } = context
      const typist = { ...context, clientInstanceId: params.clientInstanceId }
      const isMobile = params.client?.type === 'mobile'
      const useBinaryStream = params.capabilities?.terminalBinaryStream === 1 && Boolean(sendBinary)
      // Validate before registration so impossible requests cannot evict a live stream.
      if (isMobile && !useBinaryStream) {
        throw new Error('binary_terminal_stream_required')
      }
      if (signal?.aborted) {
        return
      }
      let leaf = runtime.parts.records.resolveLeafForHandle(params.terminal)
      const serializerGenerationBeforeAnyMount = isMobile
        ? runtime.parts.screens.rendererTerminalSerializer.getGenerationForHandle(params.terminal)
        : 0
      let rendererMountRequestedBeforePty = false
      const rawClientId = params.client?.id
      const canonicalClient = canonicalMobileViewportClient(params.client, pairedDeviceId)
      const clientId = canonicalClient?.id
      const canonicalParams =
        canonicalClient === params.client ? params : { ...params, client: canonicalClient }
      // Register before PTY wait so unsubscribe, replacement and socket close cancel it; client-scoped keys allow sibling watchers.
      const registration = registerTerminalSubscription({
        runtime,
        subscriptionId: rawClientId ? `${params.terminal}:${rawClientId}` : params.terminal,
        connectionId,
        requestId,
        requestSignal: signal,
        emit
      })
      try {
        if (!leaf?.ptyId && params.client) {
          rendererMountRequestedBeforePty =
            runtime.parts.screens.rendererTerminalSerializer.requestTabMount(params.terminal)
          const ptyId = await runtime.parts.records.paneWaits
            .waitForPtyId(params.terminal, 10_000, registration.signal)
            .catch(() => null)
          if (registration.released) {
            return
          }
          leaf = { ptyId }
        }
        if (isMobile && leaf?.ptyId) {
          // Opening a terminal counts as workspace use for cleanup.
          runtime.parts.sidebar.sidebarFacts?.terminalUse.noteTerminalUse(leaf.ptyId, Date.now())
        }
        if (!leaf?.ptyId) {
          const read = await runtime.parts.queries.readTerminal(params.terminal)
          if (registration.released) {
            return
          }
          emit({
            type: 'subscribed',
            streamId: null,
            lines: read.tail,
            truncated: isTerminalReadPayloadIncomplete(read)
          })
          return
        }

        const ptyId = leaf.ptyId
        registration.releaseOnPtyExit(ptyId)
        if (registration.released) {
          return
        }
        const missingHeadlessStateBeforeMobileFit =
          isMobile &&
          (rendererMountRequestedBeforePty ||
            runtime.parts.screens.hasHeadlessTerminalState(ptyId) === false)
        const args: TerminalSubscriptionArgs = {
          params: canonicalParams,
          runtime,
          registration,
          sendBinary,
          registerBinaryStreamHandler,
          emit,
          ptyId,
          clientId,
          viewer: remoteTerminalViewer(viewerDeviceId, clientCapabilities),
          pairedDeviceId,
          typedBy: () => typedByOf(typist),
          getDesktopBridgeRequesterPeerKey: () =>
            desktopBrowserBridgeRequesterPeerKey(context, params.clientInstanceId),
          isMobile,
          supportsDesktopViewportClaims: params.capabilities?.desktopViewportClaims === 1,
          supportsWriteUnavailable: params.capabilities?.writeUnavailable === 1,
          // Only a full stream that published its snapshot counts; the lease under a chat view never does.
          onEstablished: () =>
            recordMobileViewOpened(
              { clientKind, pairedDeviceId },
              {
                surface: 'terminal',
                viewKey: `terminal:${ptyId}`,
                agent: () => runtime.parts.agents.getPaneTerminalAgent(ptyId)
              }
            ),
          rendererMountRequestedBeforePty,
          missingHeadlessStateBeforeMobileFit,
          serializerGenerationBeforeMobileFit: missingHeadlessStateBeforeMobileFit
            ? rendererMountRequestedBeforePty
              ? serializerGenerationBeforeAnyMount
              : runtime.parts.screens.rendererTerminalSerializer.getGeneration(ptyId)
            : 0
        }
        if (isMobile && params.capabilities?.mobileInputLeaseOnly === 1 && Boolean(clientId)) {
          await runTerminalLeaseSubscription(args)
          return
        }
        if (!useBinaryStream) {
          await runTerminalJsonSubscription(args)
          return
        }
        await runTerminalBinarySubscription(args)
      } catch (error) {
        // Release already sent end; a later error would contradict it.
        if (registration.released) {
          return
        }
        registration.releaseSilently()
        throw error
      } finally {
        registration.release()
      }
    }
  })
]
