import { useAppStore } from '@/store/index'
import {
  buildAiVaultOriginalPaneIndex,
  findOriginalAiVaultSessionPaneInIndex
} from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-original-pane-index'
import { revealAiVaultSessionPane } from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-original-pane-actions'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { CodexSessionResumeOwner } from '../../../../../../shared/agent-session/lifecycle/codex-session-resume-ownership'

/** Only explicit history opens navigate; automatic restore keeps its existing pane. */
export function revealExistingCodexResumePane(
  session: AiVaultSession,
  owner?: CodexSessionResumeOwner
): boolean {
  if (session.agent !== 'codex') {
    return false
  }
  const executionHostId = session.executionHostId ?? LOCAL_EXECUTION_HOST_ID
  if (owner && owner.executionHostId !== executionHostId) {
    return false
  }
  if (!owner?.paneKey && !session.filePath?.trim()) {
    return false
  }
  const target = findOriginalAiVaultSessionPaneInIndex(
    buildAiVaultOriginalPaneIndex(useAppStore.getState()),
    session,
    {
      executionHostId,
      ...(owner?.workspaceId ? { workspaceId: owner.workspaceId } : {}),
      ...(owner?.paneKey ? { paneKey: owner.paneKey } : { transcriptPath: session.filePath })
    }
  )
  if (!target) {
    return false
  }
  return revealAiVaultSessionPane(target)
}
