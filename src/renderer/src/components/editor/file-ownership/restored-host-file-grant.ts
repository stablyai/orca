import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  hostSavesGrantedFiles,
  renewTerminalArtifactGrant
} from '@/runtime/files/grants/runtime-terminal-artifact-grant'
import { translate } from '@/i18n/i18n'

function getRemoteExternalFileUnavailableMessage(): string {
  return translate(
    'auto.components.editor.fileOwnership.remoteExternalFileUnavailable',
    'External local files are not available for remote workspaces.'
  )
}

/** Grants are never persisted, so a restored host file outside every workspace asks its host again. */
export async function grantRestoredHostFile(
  target: RuntimeClientTarget,
  worktreeId: string | null | undefined,
  filePath: string,
  expectedEnvironmentPairingRevision?: number,
  requireAuthorizedRoot?: true
): Promise<{ grantId: string; readOnly: boolean; byteLength?: number; binary?: true }> {
  if (target.kind !== 'environment' || !worktreeId) {
    throw new Error(getRemoteExternalFileUnavailableMessage())
  }
  const renewed = await renewTerminalArtifactGrant({
    target,
    worktreeId,
    absolutePath: filePath,
    expectedEnvironmentPairingRevision,
    requireAuthorizedRoot
  })
  if (!renewed) {
    throw new Error(getRemoteExternalFileUnavailableMessage())
  }
  return {
    grantId: renewed.grantId,
    ...(renewed.byteLength === undefined ? {} : { byteLength: renewed.byteLength }),
    ...(renewed.binary ? { binary: true as const } : {}),
    // Why: match a fresh open, which stays read-only where the host can't renew grants.
    readOnly: renewed.readOnly || !(await hostSavesGrantedFiles(target.environmentId))
  }
}
