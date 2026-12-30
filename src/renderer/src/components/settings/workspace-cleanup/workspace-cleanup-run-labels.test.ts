import { describe, expect, it } from 'vitest'
import type { Translate } from '@/i18n/use-translate'
import { formatCleanupKeepDetail } from './workspace-cleanup-run-labels'

const identityTranslate: Translate = (_key, fallback, values) => {
  let out = fallback
  for (const [name, value] of Object.entries(values ?? {})) {
    out = out.replaceAll(`{{${name}}}`, String(value))
  }
  return out
}

describe('formatCleanupKeepDetail', () => {
  it('shows blocking repositories alongside capped ignored-file samples', () => {
    const detail = formatCleanupKeepDetail(
      {
        keepCause: 'ignored-files',
        blockingRepos: ['repo-a', 'repo-b'],
        ignoredFiles: {
          count: 4,
          samplePaths: ['repo-a/.env', 'repo-a/.env.local', 'repo-a/cache.tmp'],
          complete: true
        }
      },
      identityTranslate
    )

    expect(detail).toBe('repo-a, repo-b (repo-a/.env, repo-a/.env.local, repo-a/cache.tmp +1)')
  })

  it('keeps single-repo ignored-file samples unchanged when blockingRepos is absent', () => {
    const detail = formatCleanupKeepDetail(
      {
        keepCause: 'ignored-files',
        ignoredFiles: {
          count: 4,
          samplePaths: ['.env', '.env.local', 'cache.tmp'],
          complete: true
        }
      },
      identityTranslate
    )

    expect(detail).toBe('.env, .env.local, cache.tmp +1')
  })
})
