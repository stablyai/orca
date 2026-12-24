import { execFile } from 'node:child_process'
import type { BigIntStats } from 'node:fs'
import { promisify } from 'node:util'
import { exchangeAvailable, exchangeWarning } from './source-exchange'

const inspect = promisify(execFile)
const options = { timeout: 5000, env: { LC_ALL: 'C' } }

export async function hasBasicPermissions(path: string): Promise<boolean> {
  try {
    if (process.platform === 'darwin') {
      // An extended attribute hides the mode's + marker. Each ACL entry adds a line.
      const { stdout, stderr } = await inspect('/bin/ls', ['-ldne', '--', path], options)
      return (
        !stderr &&
        /^[d-][rwx-]{9}[@ ]/.test(stdout) &&
        stdout.indexOf('\n') === stdout.length - 1 &&
        stdout.endsWith(` ${path}\n`)
      )
    }
    if (process.platform === 'linux') {
      const { stdout, stderr } = await inspect('/usr/bin/getfacl', ['-cpn', '--', path], options)
      return (
        !stderr &&
        /^user::[r-][w-][x-]\ngroup::[r-][w-][x-]\nother::[r-][w-][x-]$/.test(stdout.trim())
      )
    }
  } catch {
    return false
  }
  return false
}

export const accessWarning =
  'Cannot verify that saving will preserve access permissions. Add the source folder to Orca to edit this file.'

export async function inlineRestriction(path: string, info: BigIntStats) {
  if (info.nlink !== 1n) {
    return 'Add the source folder to Orca to edit this hard-linked file.'
  }
  if (
    Number(info.uid) !== process.getuid?.() ||
    (info.mode & 0o7000n) !== 0n ||
    !(await hasBasicPermissions(path))
  ) {
    return accessWarning
  }
  return exchangeAvailable ? undefined : exchangeWarning
}
