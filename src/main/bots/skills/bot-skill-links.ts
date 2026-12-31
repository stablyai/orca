import { mkdir, readdir, realpath, rm, rmdir, symlink } from 'node:fs/promises'
import { join } from 'node:path'

const linkedTo = (path: string): Promise<string | null> => realpath(path).catch(() => null)

async function removeLink(path: string): Promise<void> {
  await rm(path, { force: true })
  if (process.platform === 'win32') {
    // `rm` takes a junction to a network folder for missing and leaves it.
    await rmdir(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') {
        throw error
      }
    })
  }
}

async function makeLink(target: string, path: string): Promise<void> {
  if (process.platform === 'win32' && target.startsWith('\\\\')) {
    // Windows makes the junction without an error, but nothing can be read through it.
    throw new Error(`A junction can't point to a network folder: ${target}`)
  }
  await symlink(target, path, process.platform === 'win32' ? 'junction' : 'dir').catch(
    async (error: NodeJS.ErrnoException) => {
      // Taken counts only when it is this link (another Orca process made it); anything else
      // there is left alone.
      if (error.code !== 'EEXIST' || (await linkedTo(path)) !== target) {
        throw error
      }
    }
  )
}

/** Makes one skills folder hold exactly these links, in place, so an agent watching it sees the
 *  change; anything there that isn't a link is left alone. Returns why any link wasn't made
 *  or removed, once the others are. */
export async function syncSkillLinks(
  skillsDir: string,
  links: ReadonlyMap<string, string>
): Promise<unknown[]> {
  await mkdir(skillsDir, { recursive: true })
  const present = new Set<string>()
  const failures: unknown[] = []
  for (const entry of await readdir(skillsDir, { withFileTypes: true })) {
    if (!entry.isSymbolicLink()) {
      continue
    }
    const path = join(skillsDir, entry.name)
    const target = links.get(entry.name)
    if (target !== undefined && (await linkedTo(path)) === target) {
      present.add(entry.name)
    } else {
      await removeLink(path).catch((error) => failures.push(error))
    }
  }
  for (const [link, target] of links) {
    if (!present.has(link)) {
      await makeLink(target, join(skillsDir, link)).catch((error) => failures.push(error))
    }
  }
  return failures
}
