import { realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { AiVaultAgent } from '#shared/ai-vault/contracts/ai-vault-types'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { wslHomeUnlessStopped } from '../../wsl/discovery/wsl-home-unless-stopped'
import { configuredAdditionalCodexHomePaths } from './ai-vault-scan-roots'
import { isDiscoverableSessionFile } from './session-file-discovery'
import { AI_VAULT_AGENT_SOURCES } from './session-scanner-agent-sources'

/** A paired client may send any path; only a file this host's history could list is opened. */
export async function historySessionPath(
  agent: AiVaultAgent,
  filePath: string,
  distro: string | null
): Promise<string> {
  const path = resolve(filePath)
  const source = AI_VAULT_AGENT_SOURCES[agent]
  const wslHome = distro ? await wslHomeUnlessStopped(distro) : null
  const roots = source?.rootDirs(
    {
      additionalCodexSessionsDirs: configuredAdditionalCodexHomePaths().map((home) =>
        join(home, 'sessions')
      ),
      includeArchivedCodex: true
    },
    wslHome ? [wslHome] : []
  )
  const root = roots?.find((dir) => dir.trim() && isPathInsideOrEqual(resolve(dir), path))
  if (!source || !root || !isDiscoverableSessionFile(source, resolve(root), path)) {
    throw new Error('Path is not a session of this agent')
  }
  // A linked root (an account home) is fine; a link below it must not lead the read outside.
  const [realRoot, realPath] = await Promise.all([
    realpath(resolve(root)).catch(() => null),
    realpath(path).catch(() => null)
  ])
  if (
    !realRoot ||
    !realPath ||
    !isPathInsideOrEqual(realRoot, realPath) ||
    !isDiscoverableSessionFile(source, realRoot, realPath)
  ) {
    throw new Error('Path is not a session of this agent')
  }
  return path
}
