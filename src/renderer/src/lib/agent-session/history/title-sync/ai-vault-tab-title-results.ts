import type { AiVaultSessionTitle } from '../../../../../../shared/ai-vault/contracts/ai-vault-session-title'
import { isKnownHarnessInjectedUserTurnText } from '../../../../../../shared/agent-session/journal/harness-injected-user-turns'
import type { AiVaultTitleRequest } from './ai-vault-tab-title-requests'

export function requestIdentity(request: AiVaultTitleRequest): string {
  return `${request.executionHostId}\0${request.agent}\0${request.providerSession.id}`
}

export function isClaudeHarnessTitle(title: Pick<AiVaultSessionTitle, 'agent' | 'title'>): boolean {
  return title.agent === 'claude' && isKnownHarnessInjectedUserTurnText(title.title)
}

export function usableTitlesByIdentity(
  executionHostId: AiVaultTitleRequest['executionHostId'],
  titles: AiVaultSessionTitle[]
): Map<string, Pick<AiVaultSessionTitle, 'title' | 'kind'>> {
  const titleByIdentity = new Map<string, Pick<AiVaultSessionTitle, 'title' | 'kind'>>()
  for (const title of titles) {
    // Older hosts still name Claude sessions with harness markup such as /clear's command caveat.
    if (title.title.trim() && !isClaudeHarnessTitle(title)) {
      titleByIdentity.set(`${executionHostId}\0${title.agent}\0${title.sessionId}`, {
        title: title.title.trim(),
        kind: title.kind
      })
    }
  }
  return titleByIdentity
}
