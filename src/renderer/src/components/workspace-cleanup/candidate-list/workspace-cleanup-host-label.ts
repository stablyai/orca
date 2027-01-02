// @protected-copy scope=file
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { getTranslatedExecutionHostLabel } from '../../../runtime/hosts/display/execution-host-label'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { WorkspaceCleanupCandidate } from '#shared/workspace-cleanup/workspace-cleanup'
import { resolveWorkspaceCleanupRemovalHostId } from '#shared/workspace-cleanup/workspace-cleanup-host-identity'

export function getWorkspaceCleanupCandidateHostLabel(
  candidate: WorkspaceCleanupCandidate,
  t: Translate = translate
): string {
  const hostId = resolveWorkspaceCleanupRemovalHostId(candidate)
  if (!hostId) {
    return t('components.workspace.cleanup.host.unknown', 'Unknown host')
  }
  return hostId === LOCAL_EXECUTION_HOST_ID
    ? getTranslatedExecutionHostLabel(hostId)
    : (candidate.hostLabel ?? getTranslatedExecutionHostLabel(hostId))
}

export function getWorkspaceCleanupCandidateAccessibleName(
  candidate: WorkspaceCleanupCandidate,
  t: Translate = translate
): string {
  return t('components.workspace.cleanup.host.candidateName', '{{value0}} on {{value1}}', {
    value0: candidate.displayName,
    value1: getWorkspaceCleanupCandidateHostLabel(candidate, t)
  })
}
