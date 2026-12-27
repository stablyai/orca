import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { structuredAgentSessionHostTabId } from '#shared/agent-session/view/structured-agent-session-host-tab-id'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { ForegroundAgentAction } from '../../../../../shared/window-ownership/window-ownership-agent-launch'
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
  onFailed = showWorkspaceUnavailable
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
    const delivery =
      target !== owner
        ? api?.select(workspace, { focus: true, tabId })
        : api?.launchAgent({ requestId, workspace, payload: { kind: 'foreground', ...action } })
    const result = await delivery?.catch(() => null)
    if (!result?.ok) {
      onFailed(result && 'code' in result ? (result.message ?? result.code) : undefined)
    }
    return !!result?.ok
  }
}
