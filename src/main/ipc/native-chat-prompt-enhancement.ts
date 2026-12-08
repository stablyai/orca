import type { IpcMainInvokeEvent, WebContents } from 'electron'
import { z } from 'zod'
import {
  PROMPT_ENHANCEMENT_MAX_LENGTH,
  promptEnhancementInputError,
  type PromptEnhancementResult
} from '../../shared/native-chat/input/composer/native-chat-prompt-enhancement'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { enhancePrompt } from '../text-generation/requests/prompt-enhancement-request'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { isAgentSessionId } from '../../shared/agent-session/lifecycle/agent-session-record'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { isWorkspaceSpaceWindowRenderer } from '../window/workspace-space-window'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import { abortWhenRendererGone } from './renderer-requests/renderer-lifetime-abort'
import { isTrustedUIRenderer } from './ui'

const requestSchema = lazyZodSchema(() =>
  z.object({
    id: z.uuid(),
    text: z.string(),
    sessionId: z.string().refine(isAgentSessionId),
    agent: z.enum(['codex', 'claude']),
    model: z
      .string()
      .max(200)
      .regex(/^[\p{L}\p{N}][^\p{Cc}]*$/u)
  })
)
const MAX_REQUESTS_PER_MINUTE = 5
const RATE_WINDOW_MS = 60_000

function hasTrustedComposer(event: IpcMainInvokeEvent): boolean {
  return (
    event.senderFrame === event.sender.mainFrame &&
    (isTrustedUIRenderer(event.sender) || isWorkspaceSpaceWindowRenderer(event.sender))
  )
}

export function registerNativeChatPromptEnhancement(
  ipc: IpcHandleRegistrar,
  getSettings: () => GlobalSettings
): void {
  const requestsBySender = new WeakMap<WebContents, Map<string, AbortController>>()
  const attemptsBySender = new WeakMap<WebContents, number[]>()
  ipc.handle('nativeChat:cancelPromptEnhancement', (event, id: unknown) => {
    if (hasTrustedComposer(event) && typeof id === 'string') {
      requestsBySender.get(event.sender)?.get(id)?.abort()
    }
  })
  ipc.handle(
    'nativeChat:enhancePrompt',
    async (event, raw: unknown): Promise<PromptEnhancementResult> => {
      if (!hasTrustedComposer(event)) {
        return { ok: false, code: 'unconfigured' }
      }
      const parsed = requestSchema.safeParse(raw)
      if (!parsed.success) {
        return { ok: false, code: 'failed' }
      }
      const { id, text, sessionId, agent, model } = parsed.data
      const inputError =
        text.length > PROMPT_ENHANCEMENT_MAX_LENGTH
          ? 'input_too_long'
          : promptEnhancementInputError(text)
      if (inputError) {
        return { ok: false, code: inputError }
      }
      const record = getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId)
      if (!record || record.provider !== agent) {
        return { ok: false, code: 'unconfigured' }
      }
      const now = Date.now()
      const attempts = (attemptsBySender.get(event.sender) ?? []).filter(
        (at) => now - at < RATE_WINDOW_MS
      )
      const requests = requestsBySender.get(event.sender) ?? new Map<string, AbortController>()
      if (requests.has(id) || attempts.length >= MAX_REQUESTS_PER_MINUTE) {
        return { ok: false, code: 'rate_limited' }
      }
      attemptsBySender.set(event.sender, [...attempts, now])
      requestsBySender.set(event.sender, requests)
      const controller = new AbortController()
      requests.set(id, controller)
      const lifetime = abortWhenRendererGone(event.sender)
      try {
        return await enhancePrompt({
          text,
          record,
          agent,
          model,
          settings: getSettings(),
          signal: AbortSignal.any([controller.signal, lifetime.signal])
        })
      } finally {
        lifetime.dispose()
        requests.delete(id)
      }
    }
  )
}
