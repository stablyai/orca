import { readdir, rm, rmdir } from 'node:fs/promises'
import { join } from 'node:path'

/** Deletes only Orca-owned agent-hook dirs; an emptied ~/.orca goes too, anything else in it stays. */
export async function removeOrcaOwnedAgentHookDirs(input: {
  homeDir: string
  userDataPath?: string
}): Promise<void> {
  if (!input.homeDir.trim()) {
    throw new Error('Refusing to remove agent-hook scripts without a home directory')
  }
  if (input.userDataPath !== undefined && !input.userDataPath.trim()) {
    throw new Error('Refusing to remove agent-hook runtime files without a userData directory')
  }
  const orcaDir = join(input.homeDir, '.orca')
  await rm(join(orcaDir, 'agent-hooks'), { recursive: true, force: true })
  if ((await readdir(orcaDir).catch(() => ['?'])).length === 0) {
    await rmdir(orcaDir)
  }
  if (input.userDataPath) {
    await rm(join(input.userDataPath, 'agent-hooks'), { recursive: true, force: true })
  }
}
