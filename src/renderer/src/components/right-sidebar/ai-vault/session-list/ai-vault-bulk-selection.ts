import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'

import type { AiVaultListRow } from './AiVaultVirtualRow'

export function selectableVaultSessions(
  rows: readonly AiVaultListRow[],
  eligible: (session: AiVaultSession) => boolean
): Map<string, AiVaultSession> {
  const candidates = new Map<string, AiVaultSession>()
  for (const row of rows) {
    if (row.type === 'session' && eligible(row.session)) {
      candidates.set(row.session.id, row.session)
    }
  }
  return candidates
}

// A rescan can keep the row ID but replace the chat owner, host pairing or transcript.
export function retainVaultSelection(
  selected: ReadonlyMap<string, AiVaultSession>,
  candidates: ReadonlyMap<string, AiVaultSession>
): ReadonlyMap<string, AiVaultSession> {
  let kept: Map<string, AiVaultSession> | undefined
  for (const [id, row] of selected) {
    const current = candidates.get(id)
    if (
      !current ||
      current.agent !== row.agent ||
      current.executionHostId !== row.executionHostId ||
      current.hostPairingRevision !== row.hostPairingRevision ||
      current.structuredSession?.sessionId !== row.structuredSession?.sessionId ||
      current.sessionId !== row.sessionId ||
      current.filePath !== row.filePath
    ) {
      kept ??= new Map(selected)
      kept.delete(id)
    }
  }
  return kept ?? selected
}
