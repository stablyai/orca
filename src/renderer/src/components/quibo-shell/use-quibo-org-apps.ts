import { useMemo } from 'react'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  buildOrgApps,
  buildRepoApps,
  reposOnComputer,
  type QuiboAppSessions,
  type QuiboOrgApps
} from './quibo-org-apps'
import { pipelineComputers } from './quibo-pipeline-computers'
import { formatComputerName } from './QuiboTopBar'
import type { QuiboShellState } from './use-quibo-shell-state'

/** The active organisation's apps; without an organisation, the selected computer's repositories. */
export function useQuiboOrgApps(
  {
    activeComputer,
    activeOrg,
    snapshot,
    fleet,
    orgsLoading
  }: Pick<QuiboShellState, 'activeComputer' | 'activeOrg' | 'snapshot' | 'fleet' | 'orgsLoading'>,
  repos: readonly Repo[],
  hostRepos: readonly Repo[],
  worktreesByRepo: QuiboAppSessions['worktreesByRepo'],
  waitingSlugs: QuiboAppSessions['waitingSlugs'],
  sessions: QuiboAppSessions['sessions']
): QuiboOrgApps {
  return useMemo(() => {
    if (!activeOrg) {
      return {
        // Why: until the organisations load, these repositories may belong to any of them.
        apps: orgsLoading
          ? []
          : buildRepoApps({ repos: hostRepos, worktreesByRepo, waitingSlugs, sessions }),
        loading: orgsLoading,
        unread: []
      }
    }
    const readings = pipelineComputers({ activeComputer, activeOrg, snapshot, fleet })
    return buildOrgApps(
      readings.map((reading) => ({ ...reading, name: formatComputerName(reading.name) })),
      { repos: reposOnComputer(repos, activeComputer), worktreesByRepo, waitingSlugs, sessions }
    )
  }, [
    activeComputer,
    activeOrg,
    snapshot,
    fleet,
    orgsLoading,
    repos,
    hostRepos,
    worktreesByRepo,
    waitingSlugs,
    sessions
  ])
}
