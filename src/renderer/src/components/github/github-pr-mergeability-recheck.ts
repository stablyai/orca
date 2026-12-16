import {
  isGitHubMergeabilityComputing,
  type GitHubPRMergeStateInput
} from '../../../../shared/github/pull-requests/merge/pull-request-merge-state'

export type GitHubPRMergeabilityFields = Pick<
  GitHubPRMergeStateInput,
  'mergeable' | 'mergeStateStatus'
>

export type GitHubPRMergeabilityRead = GitHubPRMergeabilityFields & { headSha?: string }

export type GitHubPRMergeabilitySurface = {
  read: () => Promise<GitHubPRMergeabilityRead | null>
  isVisible: () => boolean
  onResolved: () => void
}

/** GitHub starts computing on the first read, so the first re-read usually resolves; later ones back off. */
export const MERGEABILITY_RECHECK_DELAYS_MS = [2_500, 5_000, 10_000] as const

type Entry = {
  surfaces: Set<GitHubPRMergeabilitySurface>
  attempts: number
  timer: ReturnType<typeof setTimeout> | null
  reading: boolean
  resolved: GitHubPRMergeabilityRead | null
}

// A push makes an earlier answer stale; an unknown head on either side keeps it.
function sameHead(resolved: GitHubPRMergeabilityRead, headSha: string | undefined): boolean {
  return !headSha || !resolved.headSha || resolved.headSha === headSha
}

/** One bounded re-read per PR that some visible surface shows as GitHub-computing, shared by every surface. */
export class GitHubPRMergeabilityRecheck {
  private readonly entries = new Map<string, Entry>()

  subscribe(key: string, surface: GitHubPRMergeabilitySurface, headSha?: string): () => void {
    let entry = this.entries.get(key)
    if (entry?.resolved && !sameHead(entry.resolved, headSha)) {
      // A new head starts a fresh bounded re-check rather than reusing the old answer.
      entry.resolved = null
      entry.attempts = 0
    }
    if (!entry) {
      entry = { surfaces: new Set(), attempts: 0, timer: null, reading: false, resolved: null }
      this.entries.set(key, entry)
    }
    entry.surfaces.add(surface)
    this.arm(key, entry)
    return () => {
      const current = this.entries.get(key)
      if (!current?.surfaces.delete(surface) || current.surfaces.size > 0) {
        return
      }
      if (current.timer) {
        clearTimeout(current.timer)
      }
      this.entries.delete(key)
    }
  }

  resolved(key: string, headSha?: string): GitHubPRMergeabilityFields | null {
    const resolved = this.entries.get(key)?.resolved
    return resolved && sameHead(resolved, headSha)
      ? { mergeable: resolved.mergeable, mergeStateStatus: resolved.mergeStateStatus }
      : null
  }

  /** Resumes entries that went idle while nothing showing them was visible. */
  resume(): void {
    for (const [key, entry] of this.entries) {
      this.arm(key, entry)
    }
  }

  private arm(key: string, entry: Entry): void {
    if (
      entry.timer ||
      entry.reading ||
      entry.resolved ||
      entry.attempts >= MERGEABILITY_RECHECK_DELAYS_MS.length
    ) {
      return
    }
    entry.timer = setTimeout(() => {
      entry.timer = null
      void this.fire(key, entry)
    }, MERGEABILITY_RECHECK_DELAYS_MS[entry.attempts])
  }

  private async fire(key: string, entry: Entry): Promise<void> {
    const readers = Array.from(entry.surfaces).filter((surface) => surface.isVisible())
    if (readers.length === 0) {
      return
    }
    entry.attempts += 1
    entry.reading = true
    let fields: GitHubPRMergeabilityRead | null = null
    // Surfaces may reach the PR through different routes; one that cannot read hands off to the next.
    for (const reader of readers) {
      fields = await reader.read().catch(() => null)
      if (fields || this.entries.get(key) !== entry) {
        break
      }
    }
    entry.reading = false
    if (this.entries.get(key) !== entry) {
      return
    }
    if (fields && !isGitHubMergeabilityComputing({ state: 'open', ...fields })) {
      entry.resolved = fields
      for (const surface of entry.surfaces) {
        surface.onResolved()
      }
      return
    }
    this.arm(key, entry)
  }
}

export const githubPRMergeabilityRecheck = new GitHubPRMergeabilityRecheck()
