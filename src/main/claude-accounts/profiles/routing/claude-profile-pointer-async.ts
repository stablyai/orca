import { mkdir, readFile, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { durableWriteTempPath, writeFileDurable } from '../../../filesystem/durable-file-write'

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
