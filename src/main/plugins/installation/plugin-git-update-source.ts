import { isValidAppVersion } from '../../../shared/app-lifecycle/identity/app-version'
import type { PluginLockEntry } from '../../../shared/plugins/installation/plugin-install-lockfile'
import type { PluginSelfUpdateSourceFilter } from '../../../shared/plugins/workers/plugin-host-api-self-update'
import type { GitEntry } from './plugin-git-update-candidate'
import type { PluginService } from '../plugin-service'
import { resolvePluginGitSource } from './plugin-git-ref-resolution'

export function activeGitInstall(
  service: Pick<PluginService, 'findApprovedPlugin'>,
  previous: GitEntry
) {
  const plugin = service.findApprovedPlugin(previous.pluginKey, true)
  return plugin &&
    !plugin.isDev &&
    plugin.contentHash === previous.contentHash &&
    plugin.manifest.version === previous.version
    ? plugin
    : null
}

export function isGitEntry(entry: PluginLockEntry | undefined): entry is GitEntry {
  return entry?.source.kind === 'git'
}

export function sameInstall(entry: PluginLockEntry | undefined, previous: GitEntry): boolean {
  return (
    isGitEntry(entry) &&
    entry.pluginKey === previous.pluginKey &&
    entry.contentHash === previous.contentHash &&
    entry.consentFingerprint === previous.consentFingerprint &&
    entry.resolvedCommit === previous.resolvedCommit &&
    entry.source.url === previous.source.url &&
    entry.source.ref === previous.source.ref &&
    entry.source.refKind === previous.source.refKind
  )
}

export function gitUpdateTags(
  entry: GitEntry,
  ref: string
): { current: string; candidate: string } | undefined {
  return isVersionTagSource(entry.source)
    ? { current: entry.source.ref, candidate: ref }
    : undefined
}

function safeRepositoryPath(path: string): boolean {
  const segments = path.replace(/^\//, '').split('/')
  return (
    segments.length >= 2 &&
    segments.every(
      (segment) => /^[A-Za-z0-9_.-]+$/.test(segment) && segment !== '.' && segment !== '..'
    )
  )
}

/** Canonical checkout coordinates preserve transport, port and path spelling. */
function configuredGitOrigin(url: string): string | null {
  const scp = /^git@([A-Za-z0-9.-]+):([^:]+)$/.exec(url)
  if (scp) {
    return safeRepositoryPath(scp[2]!) ? `git@${scp[1]!.toLowerCase()}:${scp[2]}` : null
  }
  try {
    const source = new URL(url)
    if (/[?#%\\]/.test(url) || source.password || !safeRepositoryPath(source.pathname)) {
      return null
    }
    if (source.protocol === 'https:' && !source.username) {
      return `https://${source.host}${source.pathname}`
    }
    if (source.protocol === 'ssh:' && source.username === 'git') {
      return `ssh://git@${source.hostname.toLowerCase()}${source.port && source.port !== '22' ? `:${source.port}` : ''}${source.pathname}`
    }
    return null
  } catch {
    return null
  }
}

export function isVersionTagSource(source: GitEntry['source']): boolean {
  return source.refKind === 'tag' && isValidAppVersion(source.ref)
}

export function matchesGitUpdateSource(
  source: GitEntry['source'],
  required: NonNullable<PluginSelfUpdateSourceFilter>
): boolean {
  return isVersionTagSource(source) && configuredGitOrigin(source.url) === required.origin
}

/** Reconfirm the preview's version-like ref before recording its branch/tag provenance. */
export async function resolvePreviewedVersionRef(
  url: string,
  ref: string,
  expectedCommit: string | undefined
): Promise<{ refKind?: 'tag' | 'branch'; checkoutRef: string }> {
  if (!expectedCommit || !isValidAppVersion(ref)) {
    return { checkoutRef: ref }
  }
  const resolution = await resolvePluginGitSource({ url, ref })
  if (!resolution.ok || resolution.commit !== expectedCommit) {
    throw new Error('plugin Git ref moved after it was checked; try again')
  }
  return {
    checkoutRef: resolution.commit,
    refKind: resolution.kind === 'tag' || resolution.kind === 'branch' ? resolution.kind : undefined
  }
}
