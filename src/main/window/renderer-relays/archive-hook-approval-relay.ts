import type { BrowserWindow } from 'electron'

import {
  ARCHIVE_HOOK_APPROVAL_TIMEOUT_MS,
  type ArchiveHookApproval,
  type ArchiveHookApprovalRelayRequest
} from '../../../shared/worktree/removal/archive-hook-decision'
import { beginHookInspectionScope } from '../../workspace-hooks/workspace-hook-inspection'
import { requestRendererReply } from './renderer-reply-request'

export async function requestArchiveHookApprovalFromRenderer(
  mainWindow: BrowserWindow,
  request: ArchiveHookApprovalRelayRequest,
  signal?: AbortSignal
): Promise<ArchiveHookApproval> {
  const scope = beginHookInspectionScope(signal)
  try {
    const { requestId: _requestId, ...approval } = await requestRendererReply<
      ArchiveHookApproval & { requestId: string }
    >(mainWindow, {
      requestChannel: 'ui:archiveHookApprovalRequest',
      replyChannel: 'ui:archiveHookApprovalReply',
      payload: { ...request, inspectionToken: scope.token },
      timeoutMs: ARCHIVE_HOOK_APPROVAL_TIMEOUT_MS,
      timeoutError: 'archive_hook_approval_timeout',
      signal
    })
    return approval
  } catch {
    return { decision: 'undecided' }
  } finally {
    scope.dispose()
  }
}
