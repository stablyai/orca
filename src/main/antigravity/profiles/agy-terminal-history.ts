import assert from 'node:assert/strict'
import { mkdir, readdir, readlink, realpath, stat, symlink, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { linkAntigravityFolder } from '../antigravity-chat-user-skills'
import { privateEntry } from '../antigravity-private-file'
import {
  ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME,
  antigravityProfileAppDataDir
} from './antigravity-profile-paths'

export const sharedAgyHistory = (home = homedir()) =>
  join(home, '.gemini', ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME)

export async function linkTerminalHistory(profile: string, home: string) {
  const links: { link: string; target: string }[] = []
  for (const name of ['conversations', 'brain', 'annotations', 'presence']) {
    const shared = join(sharedAgyHistory(home), name)
    await mkdir(shared, { recursive: true, mode: 0o700 })
    const target = await realpath(shared)
    assert((await stat(target)).isDirectory(), `Expected a history folder at ${shared}.`)
    const link = join(antigravityProfileAppDataDir(profile), name)
    const entry = await privateEntry(link)
    if (entry?.isSymbolicLink() && (await realpath(link).catch(() => null)) === target) {
      continue
    }
    const occupied = entry && !entry.isSymbolicLink()
    if (occupied && (!entry.isDirectory() || (await readdir(link)).length)) {
      throw new Error(`${link} is not empty. Move it aside and try again.`)
    }
    links.push({ link, target })
  }
  await linkTerminalHistoryFiles(profile, home)
  for (const { link, target } of links) {
    await linkAntigravityFolder(link, target, process.platform)
    assert((await privateEntry(link))?.isSymbolicLink())
  }
}

export async function linkTerminalHistoryFiles(profile: string, home = homedir()) {
  const files: { link: string; target: string; stale?: string }[] = []
  for (const name of ['history.jsonl', 'conversation_summaries.db']) {
    const link = join(antigravityProfileAppDataDir(profile), name)
    const target = join(sharedAgyHistory(home), name)
    const entry = await privateEntry(link)
    if (entry?.isFile()) {
      continue
    }
    if (entry && !entry.isSymbolicLink()) {
      throw new Error(`${link} blocks shared history. Move it aside and try again.`)
    }
    const stale = entry && (await readlink(link).catch(() => undefined))
    if (stale && (await pointsToHistoryFile(link, target, stale))) {
      continue
    }
    files.push({ link, target, stale })
  }
  for (const { link, target, stale } of files) {
    if (stale && (await readlink(link).catch(() => null)) === stale) {
      await unlink(link).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') {
          throw error
        }
      })
    }
    await symlink(target, link).catch(async (error: unknown) => {
      if (!(await privateEntry(link))?.isFile() && !(await pointsToHistoryFile(link, target))) {
        throw error
      }
    })
  }
}

async function pointsToHistoryFile(link: string, target: string, path?: string) {
  const dest = path ?? (await readlink(link))
  if (resolve(dirname(link), dest) === target) {
    return true
  }
  const [current, shared] = await Promise.all([realpath(link), realpath(target)]).catch(() => [])
  return Boolean(current && current === shared)
}
