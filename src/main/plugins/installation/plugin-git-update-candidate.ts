import { randomUUID } from 'node:crypto'
import type { PluginUpdateAccessGrowth } from '../../../shared/plugins/approval/plugin-update-access-growth'
import type { PluginGitUpdateReview } from '../../../shared/plugins/installation/plugin-git-update-review'
import type { PluginManifest } from '../../../shared/plugins/manifest/plugin-manifest'
import {
  PluginCliError,
  PLUGIN_NOT_FOUND_CODE
} from '../../../shared/plugins/approval/plugin-cli-approval'
import type { PluginLockEntry } from '../../../shared/plugins/installation/plugin-install-lockfile'
import { candidateHost } from '../cli/plugin-cli-install'
import {
  gitUpdateCandidate,
  type PluginCliInstallCandidate
} from '../cli/plugin-cli-install-candidates'

export type GitEntry = PluginLockEntry & {
  source: Extract<PluginLockEntry['source'], { kind: 'git' }>
}
export type Candidate = PluginCliInstallCandidate & {
  resolvedCommit: string
  source: { ref: string }
}
export type CandidateIdentity = {
  ref: string
  commit: string
  contentHash: string
  consentFingerprint: string
}

export function identifyGitUpdate(candidate: Candidate): CandidateIdentity {
  return {
    ref: candidate.source.ref,
    commit: candidate.resolvedCommit,
    contentHash: candidate.contentHash,
    consentFingerprint: candidate.consentFingerprint
  }
}

export async function stageGitUpdateCandidate(
  service: Parameters<typeof candidateHost>[0]['service'],
  previous: GitEntry,
  expected?: CandidateIdentity
): Promise<Candidate | null> {
  const host = candidateHost({
    service,
    executionHost: 'this Orca desktop'
  })
  const candidate = await gitUpdateCandidate(
    host,
    previous.source,
    previous.resolvedCommit,
    expected
  ).catch((error: unknown) => {
    if (expected && error instanceof PluginCliError && error.code === PLUGIN_NOT_FOUND_CODE) {
      return null
    }
    throw error
  })
  if (!candidate || 'status' in candidate) {
    return null
  }
  if (candidate.pluginKey !== previous.pluginKey) {
    await candidate.dispose()
    if (!expected) {
      throw new Error('Git source now names a different plugin')
    }
    return null
  }
  if (
    candidate.source.ref === null ||
    !candidate.resolvedCommit ||
    candidate.contentHash === previous.contentHash ||
    (expected && !matchesGitUpdateCandidate(expected, candidate))
  ) {
    await candidate.dispose()
    return null
  }
  return {
    ...candidate,
    resolvedCommit: candidate.resolvedCommit,
    source: { ...candidate.source, ref: candidate.source.ref }
  }
}

export function matchesGitUpdateCandidate(
  expected: CandidateIdentity,
  candidate: PluginCliInstallCandidate
): boolean {
  return (
    expected.ref === candidate.source.ref &&
    expected.commit === candidate.resolvedCommit &&
    expected.contentHash === candidate.contentHash &&
    expected.consentFingerprint === candidate.consentFingerprint
  )
}

/** The desktop review for a candidate that asks for more access than the installed version. */
export function gitUpdateReviewPayload(
  previous: GitEntry,
  installedManifest: PluginManifest,
  candidate: Candidate,
  accessGrowth: PluginUpdateAccessGrowth
): PluginGitUpdateReview {
  return {
    reviewId: randomUUID(),
    installedHash: previous.contentHash,
    installedManifest,
    preview: {
      pluginKey: previous.pluginKey,
      manifest: candidate.manifest,
      source: { kind: 'git', url: previous.source.url, ref: candidate.source.ref },
      resolvedCommit: candidate.resolvedCommit,
      accessGrowth,
      official: false,
      bundled: false
    }
  }
}

/** Why: staging cleanup must not replace the outcome of an update that already published. */
export async function disposeGitUpdateCandidate(candidate: Candidate): Promise<void> {
  await candidate.dispose().catch((error: unknown) => {
    console.warn('[plugins] Git update staging cleanup failed:', error)
  })
}
