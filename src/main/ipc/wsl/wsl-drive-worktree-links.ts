import { readWorktreeRecordsInUse } from '../../wsl/filesystem/distro-worktree-move/distro-worktree-kept-records'

export async function readWorktreeLinks(
  userDataPath: string,
  commonDir: string
): Promise<string[]> {
  return (await readWorktreeRecordsInUse(userDataPath, commonDir)).map(({ link }) => link)
}
