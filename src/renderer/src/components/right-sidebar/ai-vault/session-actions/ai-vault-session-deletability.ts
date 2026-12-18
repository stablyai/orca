import {
  getRuntimeEnvironmentRevision,
  isRuntimeEnvironmentContinuationPending,
  resolveContinuedRuntimeEnvironmentRevision,
  runtimeEnvironmentLifetime
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import {
  isAiVaultDatabaseRowAgent,
  isAiVaultDeletableAgent,
  isAiVaultSyntheticSessionPath as isSyntheticAiVaultSessionPath
} from '../../../../../../shared/ai-vault/contracts/ai-vault-session-deletion'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { pairingEnvironmentId } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { parseRoutableExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import '../session-list/ai-vault-session-filters'
import { agentLabel } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-filters'
import { canUseLocalAiVaultSessionPathActions } from './ai-vault-session-path-actions'

/** How the row's owning host answers delete; null support means not yet probed, so the click checks. */
export type AiVaultSessionDeleteHost = {
  label: string
  deleteSupported: boolean | null
}

/** The runtime that owns this row, or null for this computer and unroutable hosts. */
export function aiVaultSessionRuntimeEnvironmentId(
  session: Pick<AiVaultSession, 'executionHostId'>
): string | null {
  const host = parseRoutableExecutionHostId(session.executionHostId)
  return host?.kind === 'runtime' ? host.environmentId : null
}

export function aiVaultSessionDeleteTarget(
  session: Pick<AiVaultSession, 'executionHostId' | 'hostPairingRevision'>
) {
  const environmentId = aiVaultSessionRuntimeEnvironmentId(session)
  // Fence to the pairing that listed this row (or its same-host rotation), never a re-pair elsewhere.
  const pairingRevision = environmentId
    ? resolveContinuedRuntimeEnvironmentRevision(
        pairingEnvironmentId(environmentId),
        session.hostPairingRevision
      )
    : undefined
  return { environmentId, pairingRevision }
}

// Confirmation, a process check or preparing a session can outlive its host.
export function captureAiVaultSessionHost(session: AiVaultSession) {
  const target = aiVaultSessionDeleteTarget(session)
  const { environmentId, pairingRevision } = target
  const id = environmentId && pairingEnvironmentId(environmentId)
  const retirement = id ? runtimeEnvironmentLifetime(id).signal : undefined

  function isCurrent(): boolean {
    if (!id) {
      return true
    }
    const expected =
      pairingRevision === undefined
        ? undefined
        : resolveContinuedRuntimeEnvironmentRevision(id, pairingRevision)
    return (
      !retirement?.aborted &&
      !isRuntimeEnvironmentContinuationPending(id, expected) &&
      getRuntimeEnvironmentRevision(id) === expected
    )
  }
  return { ...target, isCurrent }
}

export function aiVaultSessionHostUpdateRequiredReason(
  hostLabel: string,
  t: Translate = translate
): string {
  return t(
    'auto.components.right.sidebar.AiVaultSessionRow.deleteReasonHostUpdateRequired',
    'Update {{value0}} to delete its sessions from here.',
    { value0: hostLabel }
  )
}

/** Main and the owning host revalidate disk paths; this gate mirrors their predicates for the tooltip. */
export function aiVaultSessionDeleteBlockedReason(
  session: Pick<AiVaultSession, 'agent' | 'executionHostId' | 'filePath'>,
  host: AiVaultSessionDeleteHost,
  t: Translate = translate
): string | null {
  const runtimeHosted = aiVaultSessionRuntimeEnvironmentId(session) !== null
  if (!runtimeHosted && !canUseLocalAiVaultSessionPathActions(session.executionHostId)) {
    return t(
      'auto.components.right.sidebar.AiVaultSessionRow.deleteReasonNonLocalHost',
      'Only sessions on this device can be deleted.'
    )
  }
  if (!isAiVaultDeletableAgent(session.agent)) {
    return t(
      'auto.components.right.sidebar.AiVaultSessionRow.deleteReasonUnsupportedAgent',
      "{{value0}} sessions can't be deleted from Orca.",
      { value0: agentLabel(session.agent) }
    )
  }
  // OpenCode 2 rows may carry dbPath#sessionId or a hash in a directory; other synthetic paths are non-deletable.
  if (
    isSyntheticAiVaultSessionPath(session.filePath) &&
    !isAiVaultDatabaseRowAgent(session.agent)
  ) {
    return t(
      'auto.components.right.sidebar.AiVaultSessionRow.deleteReasonSyntheticPath',
      "This session can't be deleted from Orca."
    )
  }
  if (runtimeHosted && host.deleteSupported === false) {
    return aiVaultSessionHostUpdateRequiredReason(host.label, t)
  }
  return null
}
