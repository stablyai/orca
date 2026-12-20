// What the chat offers one app frame beyond the core protocol: messages, model context, downloads and full screen.

import { createElement } from 'react'
import { requestNativeChatComposerFocus } from '../composer/focus/native-chat-composer-focus-intent'
import { structuredAgentSessionDraftScopeKey } from '../drafts/native-chat-draft-scope'
import { insertNativeChatComposerDraftText } from '../drafts/native-chat-composer-draft-insertion'
import { stripNativeChatAddedText } from '../composer/controls/native-chat-hidden-characters'
import type { ConfirmationDialogOptions } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { NativeChatMcpAppRef } from '../../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import type { Translate } from '@/i18n/use-translate'
import type { McpAppDisplayMode, McpAppDownload, McpAppHostExtras } from './mcp-app-host-extras'
import type { NativeChatMcpAppChat } from './native-chat-mcp-app-chat'
import { pairingChanged } from './mcp-app-pairing'
import { throwIfSignalAborted } from '../../../../../shared/concurrency/abort-signal-reason'
import { setMcpAppModelContext, type McpAppRow } from './mcp-app-requests'

export const MCP_APP_FULLSCREEN_SUPPORTED =
  typeof HTMLElement !== 'undefined' && 'popover' in HTMLElement.prototype

const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024
// Apps the person let send messages in one chat without asking, until Orca restarts.
const trustedMessageApps = new Set<string>()
let nextConfirmationId = 0

export type McpAppFrameExtrasDeps = {
  frame: HTMLIFrameElement
  row: McpAppRow
  app: () => NativeChatMcpAppRef
  chat: () => NativeChatMcpAppChat | null
  confirm: (options: ConfirmationDialogOptions, signal?: AbortSignal) => Promise<boolean>
  t: () => Translate
  displayMode: () => McpAppDisplayMode
  /** Commits at once, so a prompt that follows is not hidden under the full-screen app. */
  setDisplayMode: (mode: McpAppDisplayMode) => void
  isCurrent: () => boolean
  canMessage: () => boolean
  contextChanged: () => void
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// Content goes to the save dialog as the app sent it: no decode and re-encode on the UI thread.
async function fileContent(
  readResource: (uri: string) => Promise<unknown>,
  file: McpAppDownload
): Promise<{ content: string; encoding: 'utf8' | 'base64' }> {
  if (file.kind === 'embedded') {
    return file
  }
  const reply = await readResource(file.uri)
  const contents = isRecord(reply) && Array.isArray(reply.contents) ? reply.contents : []
  const content: unknown = contents[0]
  if (isRecord(content) && typeof content.text === 'string') {
    return { content: content.text, encoding: 'utf8' }
  }
  if (isRecord(content) && typeof content.blob === 'string') {
    return { content: content.blob, encoding: 'base64' }
  }
  throw new Error(`${file.name} has no contents.`)
}

// The bytes the save writes, counted without encoding them: base64 less its padding, text as UTF-8.
function fitsDownload({ content, encoding }: { content: string; encoding: string }): boolean {
  if (encoding === 'base64') {
    const padding = content.endsWith('==') ? 2 : content.endsWith('=') ? 1 : 0
    return Math.floor((content.length * 3) / 4) - padding <= MAX_DOWNLOAD_BYTES
  }
  // Each UTF-16 unit writes one to three bytes; only a length between those bounds is counted.
  if (content.length * 3 <= MAX_DOWNLOAD_BYTES || content.length > MAX_DOWNLOAD_BYTES) {
    return content.length <= MAX_DOWNLOAD_BYTES
  }
  let bytes = 0
  for (let i = 0; i < content.length && bytes <= MAX_DOWNLOAD_BYTES; i++) {
    const unit = content.charCodeAt(i)
    const pair = unit >= 0xd800 && unit < 0xdc00 && (content.charCodeAt(i + 1) & 0xfc00) === 0xdc00
    bytes += unit < 0x80 ? 1 : unit < 0x800 ? 2 : pair ? 4 : 3
    i += pair ? 1 : 0
  }
  return bytes <= MAX_DOWNLOAD_BYTES
}

export function createMcpAppFrameExtras(deps: McpAppFrameExtrasDeps): McpAppHostExtras {
  // A click in the app, not a page acting as it loads; it can't prove which control was pressed.
  const clickedInApp = (): boolean =>
    document.activeElement === deps.frame && navigator.userActivation?.isActive === true
  const requireCurrent = (): void => {
    if (!deps.isCurrent() || pairingChanged(deps.row)) {
      throw new Error('The app was closed.')
    }
  }
  const requireMessage = (): void => {
    requireCurrent()
    if (!deps.canMessage()) {
      throw new Error('App messages require a successful tool result.')
    }
  }
  return {
    sendMessage: async (text, signal) => {
      signal.throwIfAborted()
      requireMessage()
      const chat = deps.chat()
      if (!chat) {
        throw new Error("Messages aren't available here.")
      }
      // A message starts a turn with the person's authority, so only their click in the app sends one.
      if (!clickedInApp()) {
        throw new Error('Messages send only from a click in the app.')
      }
      const { server, resourceUri } = deps.app()
      const { target, sessionId } = deps.row
      // The app is its document: another of this server's apps still asks.
      const trustKey = JSON.stringify([
        target,
        deps.row.pairing?.scope,
        sessionId,
        server,
        resourceUri
      ])
      if (!trustedMessageApps.has(trustKey)) {
        const t = deps.t()
        let edit = false
        const approved = await deps.confirm(
          {
            title: t(
              'components.native-chat.mcpApp.messageTitle',
              'Send this message from the {{server}} app?',
              {
                server
              }
            ),
            // All of what would be sent stays readable, a long message scrolling in place.
            description: text,
            details: deps.row.tabId
              ? createElement(
                  'label',
                  { key: ++nextConfirmationId, className: 'flex items-center gap-2 text-sm' },
                  createElement('input', {
                    type: 'checkbox',
                    onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
                      edit = event.currentTarget.checked
                    }
                  }),
                  t(
                    'components.native-chat.mcpApp.editDraft',
                    'Edit in composer instead of sending'
                  )
                )
              : undefined,
            descriptionClassName: 'max-h-48 overflow-y-auto whitespace-pre-wrap break-words',
            confirmLabel: t('components.native-chat.mcpApp.messageSend', 'Send'),
            surface: 'security',
            dontAskAgain: {
              label: t(
                'components.native-chat.mcpApp.messageTrust',
                "Don't ask again for this app in this chat"
              ),
              onConfirmed: () => {
                if (
                  !signal.aborted &&
                  !edit &&
                  deps.isCurrent() &&
                  !pairingChanged(deps.row) &&
                  deps.canMessage()
                ) {
                  trustedMessageApps.add(trustKey)
                }
              }
            }
          },
          signal
        )
        signal.throwIfAborted()
        if (!approved) {
          throw new Error('Declined by the user.')
        }
        if (edit && deps.row.tabId) {
          requireMessage()
          const scope = structuredAgentSessionDraftScopeKey(sessionId)
          const draft = stripNativeChatAddedText(scope, text)
          if (!draft.trim()) {
            throw new Error('The message has no editable text.')
          }
          insertNativeChatComposerDraftText(scope, draft, { draftOnly: true })
          deps.setDisplayMode('inline')
          requestNativeChatComposerFocus(deps.row.tabId, { revealDraft: true })
          return 'draft' as const
        }
      }
      requireMessage()
      if (!(await chat.send(text))) {
        throw new Error("The chat didn't take the message.")
      }
      return undefined
    },
    updateModelContext: (context) =>
      setMcpAppModelContext(deps.row, context).then(deps.contextChanged),
    // The paired web client has no save dialog, so apps there aren't offered downloads.
    downloadFile: isWebClientLocation()
      ? undefined
      : async (files, readResource, signal) => {
          const save = window.api?.fs?.saveDownloadedFile
          if (!save) {
            throw new Error("Saving files isn't available here.")
          }
          if (!clickedInApp()) {
            throw new Error('Files save only from a click in the app.')
          }
          // Each file asks where to save it; cancelling one stops the rest.
          for (const file of files) {
            throwIfSignalAborted(signal)
            requireCurrent()
            const { content, encoding } = await fileContent(readResource, file)
            throwIfSignalAborted(signal)
            if (!fitsDownload({ content, encoding })) {
              throw new Error(`${file.name} is too large to save.`)
            }
            requireCurrent()
            const saved = await save({ suggestedName: file.name, content, encoding })
            if (saved.canceled) {
              return
            }
          }
        },
    requestDisplayMode: async (mode) => {
      // Full screen covers the chat, so only the person's click grants it, and not while the chat asks them something.
      if (
        mode !== 'inline' &&
        (!MCP_APP_FULLSCREEN_SUPPORTED || !clickedInApp() || deps.chat()?.awaitingUser === true)
      ) {
        return deps.displayMode()
      }
      deps.setDisplayMode(mode)
      return deps.displayMode()
    }
  }
}
