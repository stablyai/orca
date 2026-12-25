import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import type { WorkspaceExecution } from '../runtime/orchestration/db/bot-groups/bot-group-workspace-authority'

/** Explicit disclosure of one bounded text file to the original group. No directory
 * enumeration, shell, hidden entries, nested paths, links or nonregular files. */
export async function readWorkspaceText(route: WorkspaceExecution, file: string): Promise<string> {
  const fail = () => new BotFailureError('groupWorkspaceUnknown')
  if (!/^[\p{L}\p{N}_ -]{1,120}\.txt$/u.test(file)) {
    throw fail()
  }
  const { path, device, inode } = route.target
  const name = join(path, file)
  const checkRoot = async () => {
    const [root, canonical] = await Promise.all([lstat(path, { bigint: true }), realpath(path)])
    if (
      !root.isDirectory() ||
      String(root.dev) !== device ||
      String(root.ino) !== inode ||
      canonical !== path
    ) {
      throw fail()
    }
  }
  try {
    await checkRoot()
    const before = await lstat(name, { bigint: true })
    if (
      !before.isFile() ||
      before.nlink !== 1n ||
      before.size > 16384n ||
      String(before.dev) !== device
    ) {
      throw fail()
    }
    const fh = await open(
      name,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
    )
    try {
      const validate = async () => {
        const [st, after] = await Promise.all([
          fh.stat({ bigint: true }),
          lstat(name, { bigint: true })
        ])
        await checkRoot()
        if (
          st.ino !== before.ino ||
          st.dev !== before.dev ||
          st.nlink !== 1n ||
          st.ctimeNs !== before.ctimeNs ||
          st.size !== before.size ||
          after.ino !== st.ino
        ) {
          throw fail()
        }
      }
      await validate()
      const data = Buffer.alloc(Number(before.size))
      const { bytesRead } = await fh.read(data, 0, data.length, 0)
      if (bytesRead !== data.length || data.includes(0)) {
        throw fail()
      }
      await validate()
      return new TextDecoder('utf-8', { fatal: true }).decode(data)
    } finally {
      await fh.close()
    }
  } catch {
    throw fail()
  }
}
