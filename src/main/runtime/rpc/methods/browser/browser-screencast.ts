import { defineMethod, defineStreamingMethod, InvalidArgumentError } from '../../core'
import { runWithActiveRpcCaller } from '../../callers/active-call'
import { isAgentRpcCaller } from '../../callers/rpc-caller-identity'
import { isBrowserEngineSidecarLaunch } from '../../callers/browser-engine-sidecar-launch'
import { BrowserError } from '../../../../browser/browser-error'

import { BROWSER_UNAVAILABLE_ERROR_CODE } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  runtimeBrowserCommandsFactoryIsAvailable,
  runtimeBrowserPagePromptAnswer
} from '../../../browser/installation/runtime-browser-commands-factory'
import {
  FileChooserAnswer,
  PagePromptAnswer,
  DownloadCopyStream,
  ReadPrintPdf,
  ReleaseDownloadCopy,
  ReleasePrintPdf,
  Screencast,
  ScreencastAck,
  ScreencastReclaimForDesktop,
  ScreencastUnsubscribe
} from '../../../../../shared/rpc-contract/browser/browser-screencast-params'
import { acknowledgeBrowserScreencastFrame } from '../../../browser/screencast/browser-screencast-frame-credit'
import { respondToStreamedBrowserPagePrompt } from '../../../../browser/guest-lifecycle/prompts/browser-page-prompts'
import { answerBrowserFileChooser } from '../../../../browser/guest-lifecycle/prompts/browser-file-chooser-viewers'
import {
  readBrowserPrintPdf,
  releaseBrowserPrintPdf
} from '../../../../browser/guest-lifecycle/prompts/browser-print-viewers'
import {
  claimBrowserDownloadCopy,
  releaseBrowserDownloadCopy
} from '../../../../browser/guest-lifecycle/manager/downloads/browser-download-copy-offers'
import { streamBrowserDownloadCopy } from '../../../../browser/guest-lifecycle/manager/downloads/browser-download-copy-stream'
import { ownerOnly } from '../bots/access/caller-gates'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

const DOWNLOAD_COPY_OWNER_ONLY = 'Only a person at a desktop can copy a download to their computer.'

export const BROWSER_SCREENCAST_METHODS = [
  defineStreamingMethod({
    name: 'browser.screencast',
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' }
    },
    params: Screencast,
    handler: async (
      params,
      {
        runtime,
        caller,
        callerScope,
        connectionId,
        pairedDeviceId,
        clientKind,
        sendBinary,
        registerBinaryMessageHandler,
        signal
      },
      emit
    ) =>
      runWithActiveRpcCaller(caller, () =>
        runtime.browserScreencast(
          isBrowserEngineSidecarLaunch()
            ? params
            : {
                ...params,
                clipboardViewerId: undefined,
                ...(!caller || isAgentRpcCaller(caller)
                  ? { pagePrompts: undefined, clipboardWrites: undefined }
                  : {})
              },
          {
            connectionId,
            pairedDeviceId,
            // Pairing scope distinguishes phone drivers from desktop/web viewers of the same stream.
            clientKind,
            isBotShare: callerScope?.kind === 'bot-share',
            sendBinary,
            registerBinaryMessageHandler,
            signal,
            emit,
            agent: isAgentRpcCaller(caller)
          }
        )
      )
  }),
  defineMethod({
    name: 'browser.pagePromptAnswer',
    permission: 'workspace',
    share: 'not-shared',
    // Answers a streamed page's permission, sign-in or open-app prompt on the host that asked; gated on browser.page-prompts.v1.
    callers: { phone: 'execution-host', teammate: { class: 'own', hostWindow: 'none' } },
    params: PagePromptAnswer,
    // Like an ack, the answer names what it answers; only a non-agent device streaming the asking page is heard.
    handler: async (
      params,
      { caller, callerScope, pairedDeviceId }
    ): Promise<RpcResultByMethod['browser.pagePromptAnswer']> => {
      if (!isBrowserEngineSidecarLaunch() && (!caller || isAgentRpcCaller(caller))) {
        throw new InvalidArgumentError("Agents can't answer browser page prompts.")
      }
      return {
        result: await (runtimeBrowserPagePromptAnswer() ?? respondToStreamedBrowserPagePrompt)(
          pairedDeviceId,
          params,
          {
            isBotShare: callerScope?.kind === 'bot-share'
          }
        )
      }
    }
  }),
  defineMethod({
    name: 'browser.fileChooserAnswer',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'own', hostWindow: 'none' } },
    params: FileChooserAnswer,
    // Only the device the picker was handed to is heard.
    handler: async (
      params,
      { pairedDeviceId }
    ): Promise<RpcResultByMethod['browser.fileChooserAnswer']> => ({
      result: await answerBrowserFileChooser(pairedDeviceId, params)
    })
  }),
  defineMethod({
    name: 'browser.readPrintPdf',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'own', hostWindow: 'none' } },
    params: ReadPrintPdf,
    // Only the device the print was handed to can read it.
    handler: async (params, { pairedDeviceId }) => readBrowserPrintPdf(pairedDeviceId, params)
  }),
  defineMethod({
    name: 'browser.releasePrintPdf',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'own', hostWindow: 'none' } },
    params: ReleasePrintPdf,
    handler: async (params, { pairedDeviceId }) => releaseBrowserPrintPdf(pairedDeviceId, params)
  }),
  defineStreamingMethod({
    name: 'browser.downloadCopyStream',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'own', hostWindow: 'none' } },
    params: DownloadCopyStream,
    // Only the device the copy was offered to, and never an agent acting through it.
    handler: async (params, context, emit) => {
      ownerOnly(context, DOWNLOAD_COPY_OWNER_ONLY)
      const { pairedDeviceId, sendBinary, registerBinaryMessageHandler, signal } = context
      if (!sendBinary || !registerBinaryMessageHandler) {
        throw new BrowserError(
          'browser_error',
          'Copying a download needs a binary connection to the desktop.'
        )
      }
      const file = await claimBrowserDownloadCopy(pairedDeviceId, params.copyId)
      try {
        await streamBrowserDownloadCopy(file, {
          emit,
          sendBinary,
          registerBinaryMessageHandler,
          signal
        })
      } finally {
        await file.handle.close().catch(() => {})
      }
    }
  }),
  defineMethod({
    name: 'browser.releaseDownloadCopy',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'own', hostWindow: 'none' } },
    params: ReleaseDownloadCopy,
    handler: async (params, context) => {
      ownerOnly(context, DOWNLOAD_COPY_OWNER_ONLY)
      return releaseBrowserDownloadCopy(context.pairedDeviceId, params)
    }
  }),
  defineMethod({
    name: 'browser.screencast.reclaimForDesktop',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ScreencastReclaimForDesktop,
    // A desktop viewer's Take back, as on the host's own window; ends the phone's streams of the page.
    handler: async (params, context) => {
      ownerOnly(context, 'Only a person at a desktop can take a page back from the phone.')
      const { runtime } = context
      // Only pages a phone holds; a page it already left needs nothing.
      for (const [browserPageId, driver] of runtime.getAllBrowserDrivers()) {
        if (driver.kind === 'mobile' && (params.all || browserPageId === params.browserPageId)) {
          runtime.reclaimBrowserForDesktop(browserPageId)
        }
      }
      return { reclaimed: true }
    }
  }),
  defineMethod({
    name: 'browser.screencast.unsubscribe',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'own', hostWindow: 'none' } },
    params: ScreencastUnsubscribe,
    handler: async (params, { runtime, callerScope, connectionId }) => {
      if (!runtimeBrowserCommandsFactoryIsAvailable()) {
        throw new BrowserError(
          BROWSER_UNAVAILABLE_ERROR_CODE,
          'Browser automation is unavailable on this host.'
        )
      }
      // A teammate ends only their own connection's subscriptions, never the owner's live ones.
      if (callerScope?.kind === 'bot-share') {
        return {
          unsubscribed:
            connectionId !== undefined &&
            runtime.parts.events.subscriptions.cleanupIfOwnedByConnection(
              params.subscriptionId,
              connectionId
            )
        }
      }
      runtime.parts.events.subscriptions.cleanup(params.subscriptionId)
      return { unsubscribed: true }
    }
  }),
  defineMethod({
    name: 'browser.screencast.ack',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'own', hostWindow: 'none' } },
    params: ScreencastAck,
    // Late acks for an ended stream are normal; report them instead of failing the request.
    handler: async (params, { pairedDeviceId }) => ({
      credited: acknowledgeBrowserScreencastFrame(params.subscriptionId, pairedDeviceId, params.seq)
    })
  })
]
