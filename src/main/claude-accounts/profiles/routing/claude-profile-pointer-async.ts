import { mkdir, readFile, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { durableWriteTempPath, writeFileDurable } from '../../../filesystem/durable-file-write'
import type { ClaudeRuntimeAuthPreparation } from '../../runtime-auth/runtime-auth-types'
import type { ClaudeProfileDescriptor } from '../claude-profile-paths'

export function buildClaudeProfilePreparation(args: {
  profile: ClaudeProfileDescriptor | null
  home: string | null
  systemDefaultHome: string
  envPatch: Record<string, string>
}): ClaudeRuntimeAuthPreparation {
  const { profile, home, systemDefaultHome, envPatch } = args
  return {
    configDir: home ?? systemDefaultHome,
    runtime: 'host',
    wslDistro: null,
    wslLinuxConfigDir: null,
    envPatch,
    provenance: home ? `profile:${profile?.accountId}` : 'system',
    ...(home && profile
      ? { readingAccount: { accountId: profile.accountId, runtime: 'host', wslDistro: null } }
      : {})
  }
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
