import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { structuredAgentSessionHostTabId } from '#shared/agent-session/view/structured-agent-session-host-tab-id'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { ForegroundAgentAction } from '../../../../../shared/window-ownership/window-ownership-agent-launch'
import { waitForReviewOpen } from './review-bot-open'
import * as windows from './window-ownership-client'

const showWorkspaceUnavailable = (_detail?: string): void => {
  toast.error(
    translate(
      'auto.components.automations.AutomationsPage.e1bf9b1512',
      'Workspace is not available.'
    )
  )
}

/** Only local callers continue. Never replay a routed launch after a timeout. */
export function agentActionSender(
  key: string,
  hostId?: ExecutionHostId,
  sessionId?: string,
  onFailed = showWorkspaceUnavailable,
  signal?: AbortSignal
) {
  const owner = windows.ownerWindowKeyOfWorkspace(key, hostId)
  // Names the chat, so a reopened tab with its own id is found too.
  const tabId = sessionId ? structuredAgentSessionHostTabId(sessionId) : undefined
  const target = tabId ? windows.ownerWindowKeyOfTab(key, tabId, hostId) : owner
  if (
    target === windows.currentWindowKey() ||
    (target === owner && windows.isCurrentTabWindowWorkspace(key, hostId))
  ) {
    return null
  }
  const workspace = windows.workspaceRefForRenderer(key, hostId)
  return async (action: ForegroundAgentAction, requestId = createNonSecureContextUuid()) => {
    const api = window.api.ownership
    const review = action.action === 'view-worker' && target === owner ? signal : undefined
    const delivery =
      target !== owner
        ? api?.select(workspace, { focus: true, tabId })
        : api?.launchAgent({
            requestId,
            workspace,
            payload: { kind: 'foreground', ...action, ...(review ? { review: true } : {}) }
          })
    const routed = Promise.resolve(delivery)
      .catch(() => null)
      .then((result) => {
        if (!result?.ok && !signal?.aborted) {
          const failure = result && 'code' in result ? result : undefined
          // The owner reports a failed chat open. Only report a failed handoff here.
          if (!review || failure?.code !== 'launch_failed') {
            onFailed(failure?.message ?? failure?.code)
          }
        }
        return !!result?.ok && !signal?.aborted
      })
    return review ? waitForReviewOpen(requestId, review, routed) : routed
  }
}
