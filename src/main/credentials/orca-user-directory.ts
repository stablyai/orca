import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { credentialFileExists } from './credential-file-io'

export function orcaUserDir(): string {
  return join(homedir(), '.orca')
}

export async function ensureOrcaUserDir(): Promise<void> {
  const dir = orcaUserDir()
  if (!(await credentialFileExists(dir))) {
    await mkdir(dir, { recursive: true })
  }
}
