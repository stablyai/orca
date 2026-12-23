import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeOwnerOnlyFile } from './env-file'

// The names the setup guide gives the file the app and the CLI read this computer's token from.
const COPY_NAME = /^\.quibo-engine(-[\w-]+)?-token$/

/** Replaces the token in the owner's own copies of it. A file that holds any other token is left alone. */
export function refreshTokenCopies(
  previous: string | undefined,
  token: string,
  folder = os.homedir()
): void {
  if (!previous) {
    return
  }
  for (const name of fs.readdirSync(folder).filter((entry) => COPY_NAME.test(entry))) {
    const file = path.join(folder, name)
    try {
      const isCopy =
        fs.lstatSync(file).isFile() && fs.readFileSync(file, 'utf8').trim() === previous
      if (isCopy) {
        writeOwnerOnlyFile(file, `${token}\n`)
      }
    } catch (error) {
      console.error(`Could not update the token in ${file}`, error)
    }
  }
}
