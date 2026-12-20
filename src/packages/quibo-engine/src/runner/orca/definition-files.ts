import { lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Definition } from '../../contracts'
import { loadableContent, nameSchema } from '../../definitions'

// A folder carrying this ignores itself, so git never sees it; only such a folder is ever replaced.
const OWNED = '# Written by quibo-engine; replaced on every run.\n*\n'
const AGENTS_FOLDER = 'quibo-org'

const exists = async (path: string) => (await lstat(path).catch(() => null)) !== null

/** True when it made the folder; false leaves whatever was already there alone. */
async function makeDirectory(path: string): Promise<boolean> {
  try {
    await mkdir(path)
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
      return false
    }
    throw error
  }
}

/** Never writes through a symlink or junction: a repository could point one anywhere. */
async function plainDirectory(path: string, create: boolean): Promise<boolean> {
  if (create) {
    await makeDirectory(path)
  }
  return (await lstat(path).catch(() => null))?.isDirectory() ?? false
}

async function removeOwned(folder: string): Promise<void> {
  if (!(await plainDirectory(folder, false))) {
    return
  }
  const marker = await readFile(join(folder, '.gitignore'), 'utf8').catch(() => null)
  if (marker === OWNED) {
    await rm(folder, { recursive: true, force: true })
  }
}

async function claim(folder: string): Promise<boolean> {
  if (!(await makeDirectory(folder))) {
    return false
  }
  await writeFile(join(folder, '.gitignore'), OWNED, { flag: 'wx' })
  return true
}

/**
 * Puts the organisation's definitions where the agent reads them inside a run checkout. The
 * project's own files win, and what an earlier run wrote is replaced or removed.
 */
export async function writeDefinitions(
  workspace: string,
  definitions: Definition[]
): Promise<void> {
  // Rows can arrive by sync, so names are checked again before they become paths.
  const wanted = definitions.filter(
    (entry) => !entry.disabled && nameSchema.safeParse(entry.name).success
  )
  const skills = wanted.filter((entry) => entry.kind === 'skill')
  const agents = wanted.filter((entry) => entry.kind === 'agent')
  const claude = join(workspace, '.claude')
  if (!(await plainDirectory(claude, wanted.length > 0))) {
    return
  }

  const skillsFolder = join(claude, 'skills')
  if (await plainDirectory(skillsFolder, skills.length > 0)) {
    for (const entry of await readdir(skillsFolder)) {
      await removeOwned(join(skillsFolder, entry))
    }
    for (const { name, content } of skills) {
      const folder = join(skillsFolder, name)
      if (await claim(folder)) {
        await writeFile(join(folder, 'SKILL.md'), loadableContent(name, content), { flag: 'wx' })
      }
    }
  }

  const agentsFolder = join(claude, 'agents')
  if (await plainDirectory(agentsFolder, agents.length > 0)) {
    const folder = join(agentsFolder, AGENTS_FOLDER)
    await removeOwned(folder)
    const added: Definition[] = []
    for (const agent of agents) {
      if (!(await exists(join(agentsFolder, `${agent.name}.md`)))) {
        added.push(agent)
      }
    }
    if (added.length > 0 && (await claim(folder))) {
      for (const { name, content } of added) {
        await writeFile(join(folder, `${name}.md`), loadableContent(name, content), { flag: 'wx' })
      }
    }
  }
}
