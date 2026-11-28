import { gt, valid } from 'semver'
import {
  PluginCliError,
  PLUGIN_NOT_FOUND_CODE
} from '../../../shared/plugins/approval/plugin-cli-approval'
import type { PluginLockEntry } from '../../../shared/plugins/installation/plugin-install-lockfile'
import { candidateHost } from '../cli/plugin-cli-install'
import {
  gitInstallCandidate,
  type PluginCliInstallCandidate
} from '../cli/plugin-cli-install-candidates'

export type GitEntry = PluginLockEntry & {
  source: Extract<PluginLockEntry['source'], { kind: 'git' }>
}
type Candidate = PluginCliInstallCandidate & { resolvedCommit: string; source: { ref: string } }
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
  const { source } = previous
  const followsTags = source.refKind !== 'branch' && valid(source.ref) !== null
  const host = candidateHost({
    service,
    executionHost: 'this Orca desktop'
  })
  const candidate = await gitInstallCandidate(
    host,
    {
      url: source.url,
      ref: followsTags ? '' : source.ref,
      followDefaultBranch: source.ref === '',
      requiredRefKind: source.refKind === 'branch' ? 'branch' : undefined
    },
    (resolved) => {
      if (expected && (resolved.ref !== expected.ref || resolved.commit !== expected.commit)) {
        return 'stop'
      }
      if (
        followsTags &&
        (resolved.kind !== 'latest-tag' || !valid(resolved.ref) || !gt(resolved.ref, source.ref))
      ) {
        return 'stop'
      }
      return resolved.commit === previous.resolvedCommit ? 'stop' : 'continue'
    }
  ).catch((error: unknown) => {
    if (expected && error instanceof PluginCliError && error.code === PLUGIN_NOT_FOUND_CODE) {
      return null
    }
    throw error
  })
  if (!candidate) {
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
    !valid(candidate.manifest.version) ||
    !gt(candidate.manifest.version, previous.version) ||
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
