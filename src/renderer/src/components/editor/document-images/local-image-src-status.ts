import { recordRendererCrashBreadcrumb } from '@/diagnostics/crash-reporting/crash-breadcrumb-recorder'
import { basename } from '@/lib/path'
import { sliceAtCodeUnitLimit } from '../../../../../shared/text/surrogate-safe-text-slice'

export type LocalImageSrcStatus = 'loading' | 'ready' | 'failed'

/** What produced the value on screen: a URL kept from an older read must not count as current. */
export type LocalImageSrcOutcome = { key: string; generation: number; found: boolean }

/** Ready or failed only for a result of the current key and cache generation, and ready only while
 *  the cache still owns that URL: an evicted entry's URL is revoked even though nothing reread it. */
export function localImageSrcStatus({
  external,
  cacheKey,
  outcome,
  generation,
  owned
}: {
  external: boolean
  cacheKey: string | null
  outcome: LocalImageSrcOutcome | undefined
  generation: number
  /** The cache still holds the URL on screen for this key. */
  owned: boolean
}): LocalImageSrcStatus {
  if (external) {
    return 'ready'
  }
  if (!cacheKey) {
    return 'failed'
  }
  if (owned) {
    return 'ready'
  }
  if (outcome?.key !== cacheKey || outcome.generation !== generation) {
    return 'loading'
  }
  return !outcome.found ? 'failed' : 'loading'
}

const loggedReadFailures = new Set<string>()

/** Why an image read found nothing, once per image, in the main trace log; names the file, never its bytes. */
export function logLocalImageReadFailure(
  cacheKey: string,
  absolutePath: string,
  reason: 'not-an-image' | 'read-error',
  error?: unknown
): void {
  if (loggedReadFailures.has(cacheKey)) {
    return
  }
  if (loggedReadFailures.size >= 500) {
    loggedReadFailures.clear()
  }
  loggedReadFailures.add(cacheKey)
  const message = error instanceof Error ? error.message : error === undefined ? '' : String(error)
  const file = basename(absolutePath)
  recordRendererCrashBreadcrumb('local_image_read_failed', {
    file,
    reason,
    ...(message ? { error: sliceAtCodeUnitLimit(message.split(absolutePath).join(file), 300) } : {})
  })
}
