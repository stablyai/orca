import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import { durableWriteTempPath, writeFileDurable } from '../../../filesystem/durable-file-write'

export function writeClaudeProfilePointerSync(
  pointerPath: string,
  hasManagedAccounts: boolean,
  routedHome: string | null
): boolean {
  if (!hasManagedAccounts) {
    void rm(pointerPath, { force: true }).catch(() => {})
    return false
  }
  const home = routedHome ?? ''
  if (!existsSync(pointerPath) || readFileSync(pointerPath, 'utf8') !== home) {
    mkdirSync(dirname(pointerPath), { recursive: true, mode: 0o700 })
    writeFileAtomically(pointerPath, home, { mode: 0o600 })
  }
  return true
}

export async function writeClaudeProfilePointerAsync(
  pointerPath: string,
  hasManagedAccounts: boolean,
  routedHome: string | null
): Promise<boolean> {
  if (!hasManagedAccounts) {
    await rm(pointerPath, { force: true }).catch(() => {})
    return false
  }
  const home = routedHome ?? ''
  const existing = await readFile(pointerPath, 'utf8').catch(() => null)
  if (existing !== home) {
    await mkdir(dirname(pointerPath), { recursive: true, mode: 0o700 })
    await writeFileDurable(durableWriteTempPath(pointerPath), pointerPath, home, 0o600)
  }
  return true
}
