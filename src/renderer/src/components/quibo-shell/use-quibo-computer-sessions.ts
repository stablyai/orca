import { useCallback, useEffect, useMemo, useState } from 'react'
import { getWorktreeIdsWithLivePty } from '@/components/sidebar/worktree-list/listing/visible-worktree-activity-inputs'
import { refreshRuntimeSidebar } from '@/hooks/ipc-events/workspace-catalog/runtime-sidebar-refresh'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { QuiboSessionTab } from './QuiboAgentsView'
import {
  collectComputerSessions,
  computerSessionsState,
  mergeSessionsReadings,
  type QuiboComputerSession,
  type QuiboSessionsReading
} from './quibo-computer-sessions'
import { isHomeFolderRepo, reposOnComputer } from './quibo-org-apps'
import type { QuiboShellState } from './use-quibo-shell-state'

/** A list that has not arrived by then reads as failed: Orca only logs the error. */
const LOADING_LIMIT_MS = 20_000

export type QuiboComputerSessions = {
  sessions: readonly QuiboComputerSession[]
  tabs: readonly QuiboSessionTab[]
  reading: QuiboSessionsReading
  retry: () => void
}

function useOverdue(loading: boolean, scope: string): boolean {
  const [overdueScope, setOverdueScope] = useState<string | null>(null)
  useEffect(() => {
    if (!loading) {
      return
    }
    const timer = window.setTimeout(() => setOverdueScope(scope), LOADING_LIMIT_MS)
    return () => {
      window.clearTimeout(timer)
      setOverdueScope(null)
    }
  }, [loading, scope])
  return loading && overdueScope === scope
}

/** The selected computer's workspaces and running terminals, and whether they could be read. */
export function useQuiboComputerSessions(
  {
    activeComputer,
    computers,
    orgsError,
    refreshAll
  }: Pick<QuiboShellState, 'activeComputer' | 'computers' | 'orgsError' | 'refreshAll'>,
  repos: readonly Repo[],
  waitingSlugs: ReadonlySet<string>
): QuiboComputerSessions {
  const t = useTranslate()
  const worktreesByRepo = useAppStoreKey('worktreesByRepo')
  const detectedWorktreesByRepo = useAppStoreKey('detectedWorktreesByRepo')
  const folderWorkspaces = useAppStoreKey('folderWorkspaces')
  const projectGroups = useAppStoreKey('projectGroups')
  const repoCatalogByHost = useAppStoreKey('repoCatalogByHost')
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const liveWorkspaceIds = useAppStoreFields(['tabsByWorktree', 'ptyIdsByTabId'], (s) =>
    getWorktreeIdsWithLivePty(s.tabsByWorktree, s.ptyIdsByTabId)
  )

  const inScope = useMemo(
    () =>
      (activeComputer.isAllMachines
        ? computers.filter((computer) => !computer.isAllMachines)
        : [activeComputer]
      ).map((computer) =>
        // Why: a failed request proves the computer is unreachable before its status catches up.
        orgsError && computer.id === activeComputer.id
          ? { ...computer, connection: 'offline' as const }
          : computer
      ),
    [activeComputer, computers, orgsError]
  )

  const reading = useMemo(() => {
    const catalogHostIds = new Set(Object.keys(repoCatalogByHost))
    return mergeSessionsReadings(
      inScope.map((computer) => ({
        name: computer.label,
        state: computerSessionsState(computer, reposOnComputer(repos, computer), {
          catalogHostIds,
          detectedWorktreesByRepo
        })
      }))
    )
  }, [inScope, repos, repoCatalogByHost, detectedWorktreesByRepo])
  const overdue = useOverdue(reading.state === 'loading', activeComputer.id)

  const sessions = useMemo(() => {
    // Why: saved rows of a computer that is not answering are not running terminals.
    const answering = new Set(
      inScope
        .filter(({ connection }) => connection === 'connected' || connection === 'reconnecting')
        .map(({ id }) => id)
    )
    return collectComputerSessions(activeComputer, {
      repos: reposOnComputer(repos, activeComputer),
      worktreesByRepo,
      detectedWorktreesByRepo,
      folderWorkspaces,
      projectGroups,
      liveWorkspaceIds
    }).filter(({ computerId }) => answering.has(computerId))
  }, [
    activeComputer,
    inScope,
    repos,
    worktreesByRepo,
    detectedWorktreesByRepo,
    folderWorkspaces,
    projectGroups,
    liveWorkspaceIds
  ])

  const tabs = useMemo<QuiboSessionTab[]>(
    () =>
      sessions.map(({ id, computerId, label, project, live, ticketSlug }) => ({
        id,
        computerId,
        label,
        subtitle: isHomeFolderRepo(project) ? t('quibo.shell.nav.home', 'Home') : project,
        active: id === activeWorktreeId,
        live,
        waiting: ticketSlug !== null && waitingSlugs.has(ticketSlug),
        ticketSlug
      })),
    [sessions, activeWorktreeId, waitingSlugs, t]
  )

  const retry = useCallback(() => {
    void refreshAll()
    for (const { target } of inScope) {
      void (
        target.kind === 'environment'
          ? refreshRuntimeSidebar(target.environmentId, { refreshGroups: true })
          : appStoreActions.fetchAllWorktrees()
      ).catch((error: unknown) => console.error('Failed to read the workspaces:', error))
    }
  }, [inScope, refreshAll])

  return {
    sessions,
    tabs,
    reading: overdue ? { ...reading, state: 'unread' } : reading,
    retry
  }
}
