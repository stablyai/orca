import { botSideChatTab, closeBotSideChatTab } from './bot-side-chat-tab-close'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  isReopenedChatTabId,
  structuredAgentSessionHostTabId
} from '../../../../../shared/agent-session/view/structured-agent-session-host-tab-id'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { retireStructuredAgentSessionReadOwner } from '@/components/native-chat/session/structured/read/structured-agent-session-read-owner-registry'
import { forgetStructuredSessionSelection } from '@/lib/agent-session/options/structured-agent-session-selection-controller'
import { closeStructuredAgentSession } from '../requests/structured-agent-session-close'
import { withLocalSessionTabCloseOwner } from '../../web-session-tabs-sync/closing/local-session-tab-close-owner'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'

const inFlightRetirements = new Map<string, Promise<boolean>>()

function retirementKey(target: RuntimeClientTarget, worktreeId: string, sessionId: string): string {
  return `${target.kind}:${target.kind === 'environment' ? target.environmentId : 'local'}:${worktreeId}:${sessionId}`
}

export function resolveStructuredSessionHostTabId(sessionId: string, tabId?: string): string {
  return tabId && isReopenedChatTabId(tabId) ? tabId : structuredAgentSessionHostTabId(sessionId)
}

function reportRetirementError(error: unknown, onError?: (error: unknown) => void): void {
  if (onError) {
    onError(error)
  } else {
    console.warn('[structured-agent-session] host retirement failed', error)
  }
}

function isRefusedTabClose(result: unknown): boolean {
  return (
    typeof result === 'object' && result !== null && 'refused' in result && result.refused === true
  )
}

/**
 * Best-effort host cleanup; local removal must never wait for bookkeeping. Resolves false when the
 * host tab close failed, so the host may still list the chat.
 */
export function retireStructuredAgentSessionTab(args: {
  target: RuntimeClientTarget
  worktreeId: string
  sessionId: string
  hostTabId?: string
  provisional?: boolean
  onError?: (error: unknown) => void
}): Promise<boolean> {
  retireStructuredAgentSessionReadOwner(args.sessionId, args.target)
  forgetStructuredSessionSelection(args.sessionId, args.target)
  const botTab = botSideChatTab(args)
  // A bot side chat's close names its showing: one for a showing reopened since must not reuse it.
  const key = `${retirementKey(args.target, args.worktreeId, args.sessionId)}${botTab ? `:${botTab.showing}` : ''}`
  const existing = inFlightRetirements.get(key)
  if (existing) {
    return existing
  }
  const plainClose = () => closeThroughHost(args)
  const promise = (botTab ? closeBotSideChatTab(args, botTab, plainClose) : plainClose()).finally(
    () => inFlightRetirements.delete(key)
  )
  inFlightRetirements.set(key, promise)
  return promise
}

/** The chat's close and its host tab's close, as for any chat. */
function closeThroughHost(args: {
  target: RuntimeClientTarget
  worktreeId: string
  sessionId: string
  hostTabId?: string
  provisional?: boolean
  onError?: (error: unknown) => void
}): Promise<boolean> {
  const hostTabId = resolveStructuredSessionHostTabId(args.sessionId, args.hostTabId)
  const closeSession = async (): Promise<boolean> => {
    try {
      await closeStructuredAgentSession(args.target, args.sessionId)
      return true
    } catch (error) {
      reportRetirementError(error, args.onError)
      return false
    }
  }
  // Why: main echoes the host tab id it was asked to close, never this window's tab id.
  const closeHostTab = () =>
    withLocalSessionTabCloseOwner(args.worktreeId, hostTabId, () =>
      callRuntimeRpc<unknown>(args.target, 'session.tabs.close', {
        worktree: toRuntimeWorktreeSelector(args.worktreeId),
        tabId: hostTabId,
        reason: 'user'
      })
    )
  const run = async (): Promise<boolean> => {
    // Provisional local launches may never have published a snapshot row; agentSession.close fences creates and retires any landed tab.
    if (args.provisional && args.target.kind === 'local') {
      return closeSession()
    }
    try {
      const outcome = await closeHostTab()
      return !isRefusedTabClose(outcome)
    } catch (error) {
      if (hasRuntimeRpcErrorCode(error, 'tab_not_found')) {
        // Paired non-provisional absence means this tab id is already retired (or reopened under a new id); never close the conversation blindly.
        if (args.target.kind === 'environment' && !args.provisional) {
          return true
        }
        return closeSession()
      }
      reportRetirementError(error, args.onError)
      return false
    }
  }
  return run()
}
