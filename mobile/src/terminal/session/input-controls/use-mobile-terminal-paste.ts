import { separateImagePasteFromFollowingText } from '#shared/terminal/input/image-paste-following-text'
import {
  BRACKETED_PASTE_END,
  normalizeTerminalPasteLineEndings,
  wrapTerminalBracketedPasteText
} from '#shared/terminal/input/terminal-bracketed-paste-text'
import {
  isTerminalInputTooLargeWithYield,
  splitTerminalInputChunks
} from '#shared/terminal/input/terminal-input'
import { readTerminalSendAcknowledgment } from '#shared/terminal/pty/lifecycle/terminal-send-acknowledgment'
import { pressLandedAt } from '../../../platform/repeat-tap'
import { epoch } from '../../input-delivery/mobile-terminal-input-owner'
import { TERMINAL_INPUT_SEND_OPTIONS } from '../../input-delivery/terminal-send-request'
import { terminalQuestionSeen } from '../../input-delivery/terminal-question'
import { useCallback, useRef, type RefObject } from 'react'
import { translate } from '../../../i18n/mobile-i18n'
import { terminalInputSend } from '../../host-operations/mobile-terminal-operations'
import { useClipboardReader } from '../../../platform/clipboard/clipboard'
import type { TerminalModes } from '../../webview/terminal-webview-contract'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { isRpcDeliveryUnknown } from '../../../transport/rpc/rpc-delivery-ambiguity'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import {
  buildMobileTerminalImagePastePayload,
  saveMobileClipboardImageAsTempFile
} from '../../../files/attachments/mobile-clipboard-image'
import { fitMobileAgentImageBase64 } from '../../../files/attachments/mobile-agent-image-fit'

// JSON escapes a control character to 6 bytes; 64 KiB chunks stay inside the page bridge frame and the host's 1 MiB frame.
const PASTE_SEND_CHUNK_BYTES = 64 * 1024

// Match xterm's paste(): newlines become CR, and DECSET 2004 frames the text with ESC made inert.
function buildMobileTerminalClipboardTextPayload(
  text: string,
  modes: TerminalModes | undefined
): string {
  return modes?.bracketedPasteMode === true
    ? wrapTerminalBracketedPasteText(text)
    : normalizeTerminalPasteLineEndings(text)
}

type PasteChunkAcknowledgment = 'accepted' | 'refused' | 'unverifiable'
type SendTerminalUserInputChunks = (
  client: Parameters<typeof terminalInputSend.request>[0],
  chunks: readonly Parameters<typeof terminalInputSend.request>[1][],
  options?: Parameters<typeof terminalInputSend.request>[2]
) => Promise<Awaited<ReturnType<typeof terminalInputSend.request>>[]>

function readPasteChunkAcknowledgment(response: RpcResponse): PasteChunkAcknowledgment {
  if (response.ok) {
    const ack = readTerminalSendAcknowledgment(response.result)
    if (ack !== 'accepted') {
      return ack
    }
  }
  return terminalInputSend.interpret(response) === true ? 'accepted' : 'refused'
}

const ackOnError = (error: unknown): PasteChunkAcknowledgment =>
  isRpcDeliveryUnknown(error) ? 'unverifiable' : 'refused'

type SendMobileTerminalPasteChunksOptions = {
  readonly client: RpcClient
  readonly terminal: string
  readonly payload: string
  readonly bracketed: boolean
  readonly deviceToken: string | null
  readonly orderedInputSupported?: boolean
  readonly sendTerminalUserInput: typeof terminalInputSend.request
  readonly sendTerminalUserInputChunks?: SendTerminalUserInputChunks
  readonly chunkBytes?: number
}

export async function sendMobileTerminalPasteChunks({
  client,
  terminal,
  payload,
  bracketed,
  deviceToken,
  orderedInputSupported = false,
  sendTerminalUserInput,
  sendTerminalUserInputChunks,
  chunkBytes = PASTE_SEND_CHUNK_BYTES
}: SendMobileTerminalPasteChunksOptions): Promise<void> {
  const buildChunkParams = (text: string) => ({
    terminal,
    text,
    enter: false,
    ...(deviceToken ? { client: { id: deviceToken, type: 'mobile' as const } } : {})
  })
  const sendChunk = (text: string) =>
    sendTerminalUserInput(client, buildChunkParams(text), TERMINAL_INPUT_SEND_OPTIONS).then(
      readPasteChunkAcknowledgment,
      ackOnError
    )
  // Enqueue every chunk atomically as 1 waiter with no tail merging so >8 MiB pastes stay within
  // cap, frames stay <= 64 KiB, and keyboard input cannot land inside a bracketed paste.
  const pasteEpoch = epoch(client)
  const chunks = splitTerminalInputChunks(payload, chunkBytes)
  const results = sendTerminalUserInputChunks
    ? await sendTerminalUserInputChunks(client, chunks.map(buildChunkParams)).then(
        (responses) => responses.map(readPasteChunkAcknowledgment),
        (error) => chunks.map(() => ackOnError(error))
      )
    : await Promise.all(chunks.map((chunk) => sendChunk(chunk)))
  const firstFailed = results.findIndex((ack) => ack !== 'accepted')
  if (
    firstFailed !== -1 &&
    results.at(-1) !== 'accepted' &&
    bracketed &&
    client.getState() === 'connected' &&
    epoch(client) === pasteEpoch &&
    (firstFailed > 0 || (orderedInputSupported && results[0] !== 'refused'))
  ) {
    // Close a bracketed paste whose start may have landed so the program leaves paste mode.
    await sendChunk(BRACKETED_PASTE_END)
  }
  if (firstFailed !== -1 || epoch(client) !== pasteEpoch) {
    throw new Error('Terminal input was not accepted')
  }
}

type UseMobileTerminalPasteOptions = {
  readonly sendTerminalUserInput: typeof terminalInputSend.request
  readonly sendTerminalUserInputChunks?: SendTerminalUserInputChunks
  readonly orderedInputSupported?: boolean
  readonly agent?: string | null
  readonly activeHandle: string | null
  readonly activeHandleRef: RefObject<string | null>
  readonly activeSessionTabTypeRef: RefObject<string | null>
  readonly canSend: boolean
  readonly client: RpcClient | null
  readonly clientRef: RefObject<RpcClient | null>
  readonly connStateRef: RefObject<ConnectionState>
  readonly deviceTokenRef: RefObject<string | null>
  readonly flushPendingLiveInputBeforeExternalSend: (handle: string) => Promise<boolean>
  readonly getActiveWorktreeConnectionId: () => Promise<string | null>
  readonly onError: () => void
  /** The paste press, once the clipboard holds something to send. */
  readonly onStart: () => void
  readonly onBeforeSend?: (handle: string) => void
  readonly onSuccess?: () => void
  readonly ptyModesRef: RefObject<Map<string, TerminalModes>>
  readonly refreshCanPaste: () => void
  readonly showToast: (message: string, durationMs?: number) => void
}

export function useMobileTerminalPaste({
  sendTerminalUserInput,
  sendTerminalUserInputChunks,
  orderedInputSupported,
  activeHandle,
  agent,
  activeHandleRef,
  activeSessionTabTypeRef,
  canSend,
  client,
  clientRef,
  connStateRef,
  deviceTokenRef,
  flushPendingLiveInputBeforeExternalSend,
  getActiveWorktreeConnectionId,
  onError,
  onStart,
  onBeforeSend,
  onSuccess,
  ptyModesRef,
  refreshCanPaste,
  showToast
}: UseMobileTerminalPasteOptions): (text?: string) => Promise<void> {
  // Read images through native media handles: inline clipboard base64 can exceed the bridge reply cap.
  const clipboard = useClipboardReader()
  // One paste at a time owns the terminal's input, so another paste or its held-text flush cannot land inside it.
  const pasteRunningRef = useRef(false)
  // Given text (a History entry) is pasted like the clipboard's, without reading it.
  return useCallback(
    async (given?: string) => {
      if (!client || !activeHandle || !canSend) {
        return
      }
      if (pasteRunningRef.current) {
        onError()
        showToast(translate('session.useTerminalPaste.pasteFailed', 'Paste failed'), 1500)
        return
      }
      pasteRunningRef.current = true
      const pressedAt = pressLandedAt()
      const targetHandle = activeHandle
      try {
        const text = typeof given === 'string' ? given : await clipboard.readText()
        let payload: string | null = null
        let bracketed = false
        if (text.length > 0) {
          const modes = ptyModesRef.current.get(targetHandle)
          bracketed = modes?.bracketedPasteMode === true
          payload = buildMobileTerminalClipboardTextPayload(text, modes)
          onStart()
        } else if (typeof given === 'string') {
          return
        } else {
          const image = await clipboard.readImage()
          if (!image) {
            // Null also covers iOS paste denial and undecodable images.
            onError()
            showToast(
              translate(
                'session.useTerminalPaste.clipboardReadFailed',
                "Couldn't read the clipboard"
              ),
              1500
            )
            refreshCanPaste()
            return
          }
          onStart()
          const connectionId = await getActiveWorktreeConnectionId()
          const base64 = await fitMobileAgentImageBase64(image.data)
          const imagePath = await saveMobileClipboardImageAsTempFile(client, base64, {
            connectionId
          })
          payload = separateImagePasteFromFollowingText(
            buildMobileTerminalImagePastePayload(imagePath, agent),
            true
          )
        }

        if (await isTerminalInputTooLargeWithYield(payload)) {
          onError()
          console.warn('[mobile-clip] paste oversized', { length: payload.length })
          showToast(
            translate('session.useTerminalPaste.pasteTooLarge', 'Paste is too large.'),
            1500
          )
          return
        }
        // Accessory paste must follow pending IME text.
        const flushedPendingInput = await flushPendingLiveInputBeforeExternalSend(targetHandle)
        const currentClient = clientRef.current
        if (!currentClient || connStateRef.current !== 'connected') {
          onError()
          showToast(
            translate('session.useTerminalPaste.disconnected', 'Paste failed (disconnected)'),
            1500
          )
          return
        }
        if (
          targetHandle !== activeHandleRef.current ||
          activeSessionTabTypeRef.current !== 'terminal'
        ) {
          onError()
          showToast(
            translate(
              'session.useTerminalPaste.terminalChanged',
              'Paste canceled (terminal changed)'
            ),
            1500
          )
          return
        }
        // A picture takes a while to get there, and the agent can ask something meanwhile.
        if (!flushedPendingInput || !terminalQuestionSeen(targetHandle, { pressedAt })) {
          onError()
          showToast(translate('session.useTerminalPaste.pasteFailed', 'Paste failed'), 1500)
          return
        }
        onBeforeSend?.(targetHandle)
        await sendMobileTerminalPasteChunks({
          client: currentClient,
          terminal: targetHandle,
          payload,
          bracketed,
          deviceToken: deviceTokenRef.current,
          orderedInputSupported,
          sendTerminalUserInput,
          sendTerminalUserInputChunks
        })
        onSuccess?.()
        refreshCanPaste()
      } catch (e) {
        onError()
        const err = e as { name?: string; message?: string }
        const isDisconnected = connStateRef.current !== 'connected'
        console.warn('[mobile-clip] paste failed', { name: err.name, message: err.message })
        if (isDisconnected) {
          showToast(
            translate('session.useTerminalPaste.disconnected', 'Paste failed (disconnected)'),
            1500
          )
        } else if (e instanceof Error && 'reason' in e && e.reason === 'reply-too-large') {
          // The page's clipboard bridge caps one reply below desktop's paste limit.
          showToast(
            translate('session.useTerminalPaste.pasteTooLarge', 'Paste is too large.'),
            1500
          )
        } else if (err.message === 'Clipboard image is too large') {
          showToast(
            translate('session.useTerminalPaste.imageTooLarge', 'Image too large to paste'),
            1500
          )
        } else {
          showToast(translate('session.useTerminalPaste.pasteFailed', 'Paste failed'), 1500)
        }
      } finally {
        pasteRunningRef.current = false
      }
    },
    [
      sendTerminalUserInput,
      sendTerminalUserInputChunks,
      orderedInputSupported,
      activeHandle,
      agent,
      activeHandleRef,
      activeSessionTabTypeRef,
      canSend,
      client,
      clientRef,
      clipboard,
      connStateRef,
      deviceTokenRef,
      flushPendingLiveInputBeforeExternalSend,
      getActiveWorktreeConnectionId,
      onError,
      onStart,
      onBeforeSend,
      onSuccess,
      ptyModesRef,
      refreshCanPaste,
      showToast
    ]
  )
}
