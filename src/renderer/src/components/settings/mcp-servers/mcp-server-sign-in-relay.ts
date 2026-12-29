// Reconciles and retries relayed remote MCP sign-in callbacks across transient host disconnects.
import { botToolErrorMessage } from '@/components/bots/tools/bot-tools-client'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import {
  finishMcpServerSignIn,
  waitMcpServerSignIn
} from '@/runtime/mcp-servers/mcp-servers-client'
import type {
  BotToolSignInAttemptView,
  BotToolSignInFailure
} from '../../../../../shared/bot-tool-sign-in'
import type { OauthLoopbackOutcome } from '../../../../../shared/oauth-loopback-ipc'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

const isRuntimeMessage = (error: unknown, pattern: RegExp): boolean =>
  error instanceof RuntimeRpcCallError &&
  error.code === 'runtime_error' &&
  pattern.test(error.message)

export async function finishRelayedMcpSignIn(options: {
  target: RuntimeClientTarget
  flowId: string
  query: string
  expiresAt: number
  retryMs: number
  isLive: () => boolean
  getSettledOutcome: () => OauthLoopbackOutcome | null
  isTerminalWaitError: (error: unknown) => boolean
  failureWords: (code: BotToolSignInFailure) => string
  onTerminalError: (message: string, cancelHost: boolean) => void
}): Promise<OauthLoopbackOutcome> {
  const {
    target,
    flowId,
    query,
    expiresAt,
    retryMs,
    isLive,
    getSettledOutcome,
    isTerminalWaitError,
    failureWords,
    onTerminalError
  } = options
  const sleep = () => new Promise((resolve) => setTimeout(resolve, retryMs))
  const settledOutcome = (view: BotToolSignInAttemptView): OauthLoopbackOutcome | null =>
    view.state === 'done'
      ? { ok: true }
      : view.state === 'failed'
        ? { ok: false, line: failureWords(view.code) }
        : null
  const failExpired = (): OauthLoopbackOutcome => {
    const line = failureWords('expired')
    onTerminalError(line, false)
    return { ok: false, line }
  }
  const failTerminal = (error: unknown): OauthLoopbackOutcome => {
    const message = botToolErrorMessage(error)
    onTerminalError(message, true)
    return { ok: false, line: message }
  }

  let reconcile = false
  while (isLive()) {
    if (reconcile) {
      try {
        const current = await waitMcpServerSignIn(target, flowId, 0)
        const outcome = settledOutcome(current)
        if (outcome) {
          return outcome
        }
        if (current.state === 'finishing') {
          const next = settledOutcome(await waitMcpServerSignIn(target, flowId, current.revision))
          if (next) {
            return next
          }
          continue
        }
        if (Date.now() > expiresAt) {
          return failExpired()
        }
      } catch (error) {
        if (isTerminalWaitError(error)) {
          return failTerminal(error)
        }
        if (Date.now() > expiresAt) {
          return failExpired()
        }
        await sleep()
        continue
      }
    }
    try {
      return settledOutcome(await finishMcpServerSignIn(target, flowId, query)) ?? { ok: true }
    } catch (error) {
      if (isRuntimeMessage(error, /already used/i)) {
        if (reconcile) {
          await sleep()
        }
        reconcile = true
        continue
      }
      if (isTerminalWaitError(error) || isRuntimeMessage(error, /isn[’']t this sign-in/i)) {
        return failTerminal(error)
      }
      if (Date.now() > expiresAt) {
        return failExpired()
      }
      reconcile = true
      await sleep()
    }
  }
  return getSettledOutcome() ?? { ok: false }
}
