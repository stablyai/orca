import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import {
  removeFolderContextFile,
  writeFolderContextFile
} from '../acp/launch/acp-folder-context-file'
import type { AcpInstructionsLaunch } from '../acp/launch/acp-instructions'
import { botsRootFolder } from '../bots/workspaces/bot-home'
import { realFolderUnderRoot } from '../filesystem/real-folder-under-root'

async function isOutsideGit(cwd: string): Promise<boolean> {
  for (let dir = cwd; ; dir = dirname(dir)) {
    try {
      // A linked worktree has a file here. A symlink is also unsafe.
      await lstat(join(dir, '.git'))
      return false
    } catch (error) {
      if (errnoCodeOrUnknown(error) !== 'ENOENT') {
        return false
      }
    }
    if (dirname(dir) === dir) {
      return true
    }
  }
}

/** Opens in one home wait for each other, so none reads or removes another's text. */
const opening = new Map<string, Promise<void>>()

/** Every agent on the bot reads AGENTS.md, and Muse keeps what it read with the session (checked
 *  live on 1.5.5), so Orca's text is there only while a Muse session opens. */
async function placeRules(home: string, text: string): Promise<() => Promise<void>> {
  const previous = opening.get(home) ?? Promise.resolve()
  let release!: () => void
  const held = previous.then(() => new Promise<void>((resolve) => (release = resolve)))
  opening.set(home, held)
  await previous
  const before = await lstat(join(home, 'AGENTS.md')).catch(() => null)
  const undo = async (): Promise<void> => {
    try {
      await removeFolderContextFile(home, 'AGENTS.md', 'Muse', before?.mode)
    } finally {
      release()
      if (opening.get(home) === held) {
        opening.delete(home)
      }
    }
  }
  try {
    if (!(await writeFolderContextFile(home, 'AGENTS.md', 'Muse', text))) {
      throw new Error('Muse could not write standing instructions to AGENTS.md')
    }
  } catch (error) {
    await undo().catch(() => undefined)
    throw error
  }
  return undo
}

export async function deliverMuseBotInstructions(
  { cwd, text }: { cwd: string; text: string },
  botsRoot = botsRootFolder()
): Promise<AcpInstructionsLaunch> {
  const root = resolve(botsRoot)
  const folder = resolve(cwd)
  const realRoot = await realpath(root).catch(() => null)
  const home = realRoot ? join(realRoot, basename(folder)) : null
  if (
    !realRoot ||
    !home ||
    dirname(folder) !== root ||
    (await realFolderUnderRoot(root, realRoot, [basename(folder)])) !== 'real' ||
    !(await lstat(join(home, 'bot.json')).catch(() => null))?.isFile() ||
    !(await isOutsideGit(home))
  ) {
    throw new Error('Muse standing instructions require an Orca bot home outside Git')
  }
  // Muse loads workspace rules and skills only when this launch trusts its managed bot home.
  return { args: ['--trust-workspace'], aroundSessionOpen: () => placeRules(home, text) }
}
