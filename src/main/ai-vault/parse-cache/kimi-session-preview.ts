import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'
import type { SessionFileCandidate } from '../session-scanner-types'
import { getSessionParseCacheEntry } from './session-parse-cache-store'

/** Keep the last confirmed preview through a wire refusal only while the manifest is unchanged. */
export function cachedKimiPreview(
  candidate: SessionFileCandidate,
  platform: NodeJS.Platform
): AiVaultSession | null {
  if (candidate.agent !== 'kimi') {
    return null
  }
  const { file } = candidate
  const entry = getSessionParseCacheEntry(file.path)
  return entry?.platform === platform &&
    entry.mtimeMs === file.mtimeMs &&
    entry.sizeBytes === file.sizeBytes &&
    file.manifestDigest !== undefined &&
    entry.manifestDigest === file.manifestDigest &&
    entry.session?.agent === 'kimi'
    ? entry.session
    : null
}
