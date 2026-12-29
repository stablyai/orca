import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { structuredAgentSessionHostTabId } from '../../../../../shared/agent-session/view/structured-agent-session-host-tab-id'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { ForegroundAgentAction } from '../../../../../shared/window-ownership/window-ownership-agent-launch'
import * as windows from './window-ownership-client'

/** Only local callers continue. Never replay a routed launch after a timeout. */
export function agentActionSender(key: string, hostId?: ExecutionHostId, sessionId?: string) {
  const owner = windows.ownerWindowKeyOfWorkspace(key, hostId)
  const tabId = sessionId ? structuredAgentSessionHostTabId(sessionId) : undefined
  const target = sessionId ? windows.ownerWindowKeyOfAgentSession(key, sessionId, hostId) : owner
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
      toast.error(
        translate(
          'auto.components.automations.AutomationsPage.e1bf9b1512',
          'Workspace is not available.'
        )
      )
    }
    return !!result?.ok
  }
}
