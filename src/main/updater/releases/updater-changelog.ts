<<<<<<< HEAD
import { app, net } from 'electron'
=======
import { mainSessionFetch } from '../../network/main-session-fetch'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
import type { ChangelogData } from '../../../shared/updater/update-status-types'
import { compareVersions } from './updater-fallback'
import { resolveTopoCloudOrigin } from '../../../shared/network/topo-cloud-build-urls'
import { TOPO_RELEASES_URL } from '../../../shared/topo-project-links'

type ChangelogEntry = {
  version: string
  title: string
  description: string
  mediaUrl?: string
  releaseNotesUrl: string
}

const CHANGELOG_URL = TOPO_RELEASES_URL

function isValidEntry(entry: ChangelogEntry): boolean {
  return (
    typeof entry.title === 'string' &&
    typeof entry.description === 'string' &&
    typeof entry.releaseNotesUrl === 'string'
  )
}

function hasRichContent(entry: ChangelogEntry): boolean {
  return Boolean(entry.mediaUrl)
}

export async function fetchChangelog(
  incomingVersion: string,
  localVersion: string
): Promise<ChangelogData | null> {
<<<<<<< HEAD
  const res = await net.fetch(
    `${resolveTopoCloudOrigin(process.env, app.isPackaged)}/whats-new/changelog.json`,
    {
      signal: AbortSignal.timeout(5000)
    }
  )
=======
  const res = await mainSessionFetch('https://orca.dev/whats-new/changelog.json', {
    signal: AbortSignal.timeout(5000)
  })
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
  if (!res.ok) {
    return null
  }
  const json: unknown = await res.json()

  if (!Array.isArray(json)) {
    return null
  }
  const entries = json as ChangelogEntry[]

  const localIndex = entries.findIndex((e) => e.version === localVersion)

  const incomingIndex = entries.findIndex((e) => e.version === incomingVersion)
  if (incomingIndex !== -1) {
    const entry = entries[incomingIndex]
    if (isValidEntry(entry) && hasRichContent(entry)) {
      const releasesBehind =
        localIndex === -1
          ? null
          : localIndex - incomingIndex > 0
            ? localIndex - incomingIndex
            : null
      const { version: _, ...release } = entry
      return { release, releasesBehind }
    }
  }

  // Releases without media reuse a recent highlight the user may not have seen.
  for (let i = 0; i < entries.length; i++) {
    const candidate = entries[i]
    if (!isValidEntry(candidate) || !hasRichContent(candidate)) {
      continue
    }

    // Users may have missed their current version's card; reject only older highlights.
    if (localIndex !== -1) {
      if (localIndex < i) {
        continue
      }
    } else if (compareVersions(localVersion, candidate.version) >= 0) {
      // compareVersions also returns zero for unparseable versions; skip uncertain matches.
      continue
    }

    // Count from the incoming update, not the displayed highlight; an unlisted incoming tag starts at zero.
    const effectiveIncomingIndex = incomingIndex !== -1 ? incomingIndex : 0
    const releasesBehind =
      localIndex === -1
        ? null
        : localIndex - effectiveIncomingIndex > 0
          ? localIndex - effectiveIncomingIndex
          : null
    const { version: _, ...release } = candidate
    // Fallback content may not match the incoming version; link to the full changelog.
    return { release: { ...release, releaseNotesUrl: CHANGELOG_URL }, releasesBehind }
  }

  return null
}
