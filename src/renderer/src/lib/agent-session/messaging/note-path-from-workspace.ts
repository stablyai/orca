import { joinHostRelativeFilePath } from '@/lib/path'
import { relativePathInsideRoot } from '../../../../../shared/file-access/cross-platform-path'
import {
  isWslUncPath,
  toWslExecutionSpace,
  windowsDrivePathToLinux
} from '../../../../../shared/file-access/wsl-paths'

/** A repo file as an agent in another workspace can open it: relative when inside, else absolute. */
export function notePathFromWorkspace(
  workspacePath: string,
  repoPath: string,
  filePath: string
): string {
  const toAgentPath = (path: string): string =>
    isWslUncPath(workspacePath)
      ? (windowsDrivePathToLinux(path) ?? toWslExecutionSpace(path))
      : path
  const absolute = toAgentPath(joinHostRelativeFilePath(repoPath, filePath))
  return relativePathInsideRoot(toAgentPath(workspacePath), absolute) ?? absolute
}
