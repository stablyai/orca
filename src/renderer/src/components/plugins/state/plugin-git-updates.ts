import { PLUGIN_COMMIT_PATTERN } from '../../../../../shared/plugins/installation/plugin-install-lockfile'
import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import type { PluginSelfUpdateCheck } from '../../../../../shared/plugins/workers/plugin-host-api-self-update'
import { isPluginEnabled, pluginNeedsReview } from '../presentation/plugin-status-presentation'
import type { PluginListEntry } from '../list/plugin-list-entries'

export type CheckedGitUpdate = {
  source: NonNullable<PluginHostListEntry['source']>
  candidate: Extract<PluginSelfUpdateCheck, { status: 'available' }>
}

export function canCheckGitUpdate(plugin: PluginHostListEntry): boolean {
  const { source } = plugin
  return (
    source?.kind === 'git' &&
    source.ref !== undefined &&
    !PLUGIN_COMMIT_PATTERN.test(source.ref) &&
    !plugin.isDev &&
    !plugin.bundled &&
    !plugin.blockedByKillList &&
    isPluginEnabled(plugin) &&
    !pluginNeedsReview(plugin)
  )
}

/** A refresh may replace an install under the same key while a check is in flight. */
export function currentGitCandidate(plugin: PluginHostListEntry, checked?: CheckedGitUpdate) {
  const { source } = plugin
  return checked &&
    source?.kind === 'git' &&
    checked.candidate.currentVersion === plugin.version &&
    checked.source.url === source.url &&
    checked.source.ref === source.ref &&
    checked.source.refKind === source.refKind &&
    checked.source.resolvedCommit === source.resolvedCommit &&
    checked.source.contentHash === source.contentHash
    ? checked.candidate
    : null
}

export function pluginUpdateAction(entry: PluginListEntry, intent: 'check' | 'update') {
  const { pluginKey, installed, gitCandidateId } = entry
  if (installed?.source?.kind !== 'git') {
    return { kind: 'catalog' } as const
  }
  if (!entry.updatable) {
    return null
  }
  if (intent === 'check') {
    return { kind: 'check', pluginKey, source: installed.source } as const
  }
  return gitCandidateId
    ? ({ kind: 'update', pluginKey, candidateId: gitCandidateId } as const)
    : null
}
