import { basename } from 'node:path'
import { englishTranslate } from '../../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'
import type { SkillDiscoverySource } from '../../../shared/skills/discovery/skills'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { stablePathId } from './skill-discovery-classification'

/** SSH repos this host cannot read, reported so the gap is visible instead of silent (#11466). */
export function buildRemoteRepoSkillSources(repos: readonly Repo[]): SkillDiscoverySource[] {
  const sources = new Map<string, SkillDiscoverySource>()
  for (const repo of repos) {
    const hostId = getRepoExecutionHostId(repo)
    // Why SSH only: a paired runtime's repos are scanned by that runtime when it is the focus.
    if (parseExecutionHostId(hostId)?.kind !== 'ssh') {
      continue
    }
    const id = `repo-remote-${stablePathId(`${hostId}\0${repo.path}`)}`
    const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
    sources.set(id, {
      id,
      label: translate('skills.sourceLabel.repo', 'Repo {{name}}', {
        name: basename(repo.path)
      }),
      path: repo.path,
      sourceKind: 'repo',
      providers: ['agent-skills', 'claude'],
      owner: null,
      exists: false,
      skippedReason: 'remote-repo'
    })
  }
  return [...sources.values()]
}
