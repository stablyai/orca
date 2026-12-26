import { app } from 'electron'
import { readWorktreeRecordsInUse } from '../../wsl/filesystem/distro-worktree-move/distro-worktree-kept-records'

export const readWorktreeRecords = (
  commonDir: string
): Promise<{ entry: string; link: string }[]> =>
  readWorktreeRecordsInUse(app.getPath('userData'), commonDir)

export async function readWorktreeLinks(commonDir: string): Promise<string[]> {
  return (await readWorktreeRecords(commonDir)).map(({ link }) => link)
}
