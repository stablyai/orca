import { isAbsolute } from 'node:path'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { hostCopyEnglish } from '#shared/host-copy/host-copy'
import { getResolvedFolderWorkspacePathStatus } from '../../project-groups/folder-workspace-path-status'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { describeWslUncAccessDenied } from '../../wsl/filesystem/wsl-unc-access-denied'
import { runAsWslUserAct, wslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'

export async function assertExistingLocalFolder(
  path: string,
  store: Pick<RuntimeStore, 'getSettings'>
): Promise<void> {
  if (!isAbsolute(path)) {
    throw new Error('Project path must be an absolute path')
  }
  await runAsWslUserAct(wslDistroForPath(path), async () => {
    // A paired client can name this filesystem with a runtime host ID.
    const status = await getResolvedFolderWorkspacePathStatus(
      { folderPath: path },
      LOCAL_EXECUTION_HOST_ID
    )
    if (!status.exists) {
      const accessDenied = await describeWslUncAccessDenied(path, store.getSettings())
      throw new Error(
        accessDenied ??
          (status.reason === 'missing'
            ? `Folder does not exist: ${path}. Choose an existing folder.`
            : status.reason === 'not-directory'
              ? `Path is not a folder: ${path}. Choose a folder instead.`
              : hostCopyEnglish('folderInaccessible', { path }))
      )
    }
  })
}
