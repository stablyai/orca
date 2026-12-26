import { translate } from '@/i18n/i18n'
import { userNamedFileAccess } from '@/lib/files/access/local-file-access'
import { describeSharedDropFailureReason } from '@/lib/files/drop/drop-skip-reason-copy'
import { joinPath } from '@/lib/path'
import { emulatorMessageText } from '@/lib/simulator/launch/emulator-error-copy'
import {
  resolveAgentStagingWorktreePath,
  stageClientFilesForAgent
} from '@/runtime/files/imports/agent-file-staging'
import { deleteRuntimeRelativePath } from '@/runtime/files/mutations/runtime-file-mutation-client'
import {
  droppedFileRefusal,
  lowerCaseExtension
} from '../../../../../shared/emulator/emulator-added-file'
import { emulatorCodedMessage } from '../../../../../shared/emulator/emulator-failure-copy'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  getRuntimePathBasename,
  relativePathInsideRoot
} from '../../../../../shared/file-access/cross-platform-path'
import { DROP_STAGING_RELATIVE_DIR } from '../../../../../shared/file-import/drop-staging-ignore'

/** Throws for a file not worth uploading. A server's emulator pane only runs iOS Simulators. */
async function assertWorthUploading(path: string): Promise<void> {
  const name = getRuntimePathBasename(path)
  // An unreadable path is left for the upload to report.
  const stat = await window.api.fs
    .stat({ filePath: path, access: userNamedFileAccess() })
    .catch(() => null)
  const refusal =
    lowerCaseExtension(name) === '.apk'
      ? emulatorCodedMessage('androidAppOnIos')
      : droppedFileRefusal(name, stat?.isDirectory ?? false)
  if (refusal) {
    throw new Error(emulatorMessageText(refusal))
  }
}

export type ServerCopy = {
  path: string
  /** Removes the copy once the device has it. */
  discard: () => Promise<void>
}

/** Copies one of this computer's files to the server. */
export async function stageFileOnServer(
  worktreeId: string,
  environmentId: string,
  path: string
): Promise<ServerCopy> {
  await assertWorthUploading(path)
  const worktreePath = resolveAgentStagingWorktreePath(
    worktreeId,
    undefined,
    toRuntimeExecutionHostId(environmentId),
    environmentId
  )
  if (!worktreePath) {
    throw new Error(
      translate(
        'components.emulatorPane.drop.serverCannotReceive',
        "Couldn't copy files to the computer running this device. Workspaces on an SSH host aren't supported."
      )
    )
  }
  const { staged, skipped, failed } = await stageClientFilesForAgent(
    { runtimeEnvironmentId: environmentId, worktreeId, worktreePath },
    [path],
    undefined,
    { keepNames: true }
  )
  const [copy] = staged
  if (!copy) {
    // The shared copy keeps the server's raw text, which can name its paths, out of the banner.
    const rejected: { reason?: string; status: 'skipped' | 'failed' } = skipped[0]
      ? { reason: skipped[0].reason, status: 'skipped' }
      : { reason: failed[0]?.reason, status: 'failed' }
    throw new Error(describeSharedDropFailureReason([rejected]))
  }
  return {
    path: copy.hostPath,
    discard: async () => {
      // keepNames gives each upload its own folder, so removing that folder removes only the copy.
      const dropsDir = joinPath(worktreePath, DROP_STAGING_RELATIVE_DIR)
      const folder = relativePathInsideRoot(dropsDir, copy.hostPath)?.split('/')[0]
      if (!folder) {
        return
      }
      await deleteRuntimeRelativePath(
        { target: { kind: 'environment', environmentId }, worktreeId, worktreePath },
        `${DROP_STAGING_RELATIVE_DIR}/${folder}`,
        true
      ).catch(() => {})
    }
  }
}
