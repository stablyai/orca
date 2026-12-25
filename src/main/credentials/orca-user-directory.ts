import { mkdir, stat } from 'node:fs/promises'
import { orcaHomeDir } from '../../shared/app-profiles/app-profile-homes'

export function orcaUserDir(): string {
  return orcaHomeDir()
}

export async function ensureOrcaUserDir(): Promise<void> {
  const dir = orcaUserDir()
  try {
    await stat(dir)
  } catch {
    await mkdir(dir, { recursive: true })
  }
}
