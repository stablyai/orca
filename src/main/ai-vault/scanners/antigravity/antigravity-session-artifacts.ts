import type { Dirent } from 'node:fs'
import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import type { SessionFileDiscovery } from '../../session-scanner-types'
import { antigravityConversationDirFromTranscriptPath } from './session-scanner-antigravity-paths'

/** Return the lexicographically first visible top-level artifact file in a `<brain>/<id>/` listing. */
export function firstVisibleAntigravityArtifactFileName(entries: readonly Dirent[]): string | null {
  // Names only: agy's own state (.system_generated, scratch, .user_uploaded) lives in subdirectories.
  let first: string | null = null
  for (const entry of entries) {
    if (entry.isFile() && !entry.name.startsWith('.') && (first === null || entry.name < first)) {
      first = entry.name
    }
  }
  return first
}

export function withAntigravityArtifactPaths(
  sessions: AiVaultSession[],
  discoveries: readonly SessionFileDiscovery[]
): AiVaultSession[] {
  const artifactPaths = discoveries.flatMap((discovery) =>
    discovery.antigravityArtifactPaths?.size ? [discovery.antigravityArtifactPaths] : []
  )
  if (artifactPaths.length === 0) {
    return sessions
  }
  return sessions.map((session) => {
    if (session.agent !== 'antigravity') {
      return session
    }
    const conversationDir = antigravityConversationDirFromTranscriptPath(session.filePath)
    if (!conversationDir) {
      return session
    }
    const artifactPath = artifactPaths
      .map((paths) => paths.get(conversationDir))
      .find((path) => path !== undefined)
    return artifactPath ? { ...session, antigravityArtifactPath: artifactPath } : session
  })
}
