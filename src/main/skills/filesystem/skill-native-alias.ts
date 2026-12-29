import { mkdir, realpath, symlink } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'

async function createAlias(
  target: string,
  destinationPath: string,
  realTarget: (target: string) => Promise<string>
): Promise<void> {
  const parent = dirname(destinationPath)
  await mkdir(parent, { recursive: true })
  if (process.platform === 'win32') {
    await symlink(resolve(target), destinationPath, 'junction')
    return
  }
  const realParent = await realpath(parent).catch(() => resolve(parent))
  await symlink(relative(realParent, await realTarget(target)), destinationPath, 'dir')
}

/** Windows junction (no privilege needed) or a POSIX link relative to the real parent. */
export async function createNativeSkillAlias(
  canonicalPath: string,
  destinationPath: string
): Promise<void> {
  await createAlias(canonicalPath, destinationPath, realpath)
}

/** Like createNativeSkillAlias, but a link at `slotPath` (a skill manager's) is followed, not captured. */
export async function createNativeSkillSlotAlias(
  slotPath: string,
  destinationPath: string
): Promise<void> {
  await createAlias(slotPath, destinationPath, async (target) =>
    join(await realpath(dirname(target)), basename(target))
  )
}
