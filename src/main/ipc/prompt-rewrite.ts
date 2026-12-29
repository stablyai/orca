import {
  canRewritePrompt,
  type PromptRewriteRequest,
  type PromptRewriteResult
} from '#shared/native-chat/input/composer/prompt-rewrite'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { textGenerationFailure } from '#shared/text-generation/text-generation-failure-copy'
import type { Store } from '../persistence/loading-store/store'
import type { CommitMessageAgentEnvironmentResolvers } from '../text-generation/execution/commit-message-agent-environment'
import { rewritePrompt } from '../text-generation/requests/prompt-rewrite'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import { isFullTrustRendererSender } from './renderer-requests/main-renderer-sender-trust'

export function registerPromptRewrite(
  ipc: IpcHandleRegistrar,
  store: Pick<Store, 'getSettings'>,
  environment?: CommitMessageAgentEnvironmentResolvers
): void {
  const pending = new Map<number, { id: string; cancel: () => void }>()
  const starts: number[] = []
  ipc.handle('nativeChat:cancelRewrite', (event, id: unknown) => {
    if (!isFullTrustRendererSender(event.sender)) {
      return
    }
    const current = pending.get(event.sender.id)
    if (current && current.id === id) {
      current.cancel()
    }
  })
  ipc.handle(
    'nativeChat:rewritePrompt',
    async (event, request: PromptRewriteRequest): Promise<PromptRewriteResult> => {
      const { sender } = event
      if (!isFullTrustRendererSender(sender)) {
        return { status: 'invalid' }
      }
      if (
        typeof request?.text !== 'string' ||
        !canRewritePrompt(request.text) ||
        typeof request.id !== 'string' ||
        !/^[\da-f-]{36}$/i.test(request.id) ||
        sender.isDestroyed()
      ) {
        return { status: 'invalid' }
      }
      const windowId = sender.id
      const now = Date.now()
      while (starts.length && starts[0] <= now - 60_000) {
        starts.shift()
      }
      if (pending.has(windowId) || starts.length >= 6) {
        return { status: 'busy' }
      }
      starts.push(now)
      const controller = new AbortController()
      const cancel = () => controller.abort()
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45_000)])
      pending.set(windowId, { id: request.id, cancel })
      sender.once('destroyed', cancel)
      const operation = rewritePrompt(request, store.getSettings(), environment, signal)
      try {
        return await waitForPromiseWithSignal(operation, signal)
      } catch {
        if (controller.signal.aborted) {
          return { status: 'canceled' }
        }
        return signal.aborted
          ? { status: 'failed', ...textGenerationFailure('timedOut', { seconds: 45 }) }
          : { status: 'invalid' }
      } finally {
        await operation.catch(() => undefined)
        pending.delete(windowId)
        sender.removeListener('destroyed', cancel)
      }
    }
  )
}
