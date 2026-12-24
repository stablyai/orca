import { useCallback, useEffect, useMemo, useState } from 'react'
import { getWorktreeIdsWithLivePty } from '@/components/sidebar/worktree-list/listing/visible-worktree-activity-inputs'
import { refreshRuntimeSidebar } from '@/hooks/ipc-events/workspace-catalog/runtime-sidebar-refresh'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import { agentWorkspaceIds } from './quibo-agent-workspaces'
import type { QuiboAgentWork } from './quibo-agent-owner'
import type { QuiboSessionTab } from './QuiboAgentsView'
import {
  collectComputerSessions,
  computerSessionsState,
  groupSessionsReadings,
  type QuiboComputerSession,
  workspaceListsState,
  type QuiboSessionsReading
} from './quibo-computer-sessions'
import { isHomeFolderRepo, reposOnComputer } from './quibo-org-apps'
import { sourceCardId } from './quibo-pipeline-rows'
import { useQuiboBotHomes } from './use-quibo-bot-homes'
import type { QuiboShellState } from './use-quibo-shell-state'

/** A list that has not arrived by then reads as failed: Orca only logs the error. */
const LOADING_LIMIT_MS = 20_000

/** A tab with what tells whose it is. */
export type QuiboUnplacedSessionTab = Omit<QuiboSessionTab, 'owner'> & { work: QuiboAgentWork }

export type QuiboComputerSessions = {
  sessions: readonly QuiboComputerSession[]
  tabs: readonly QuiboUnplacedSessionTab[]
  /** What could not be read, or not yet; empty when the list is complete. */
  readings: readonly QuiboSessionsReading[]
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
  const isBotHome = useQuiboBotHomes()
  const hostLabel = useCallback(
    (hostId: ExecutionHostId) =>
      selectExecutionHostDisplayLabel(useAppStore.getState(), hostId, { t }),
    [t]
  )
  const liveWorkspaceIds = useAppStoreFields(['tabsByWorktree', 'ptyIdsByTabId'], (s) =>
    getWorktreeIdsWithLivePty(s.tabsByWorktree, s.ptyIdsByTabId)
  )
  const agentIds = useAppStoreFields(
    [
      'tabsByWorktree',
      'ptyIdsByTabId',
      'terminalLayoutsByTabId',
      'agentStatusByPaneKey',
      'sleepingAgentSessionsByPaneKey',
      'paneForegroundAgentByPaneKey'
    ],
    useShallow(agentWorkspaceIds)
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

  const states = useMemo(() => {
    const catalogHostIds = new Set(Object.keys(repoCatalogByHost))
    const sshRepos = new Map<ExecutionHostId, Repo[]>()
    for (const repo of inScope.some(({ isLocal }) => isLocal) ? repos : []) {
      const hostId = getRepoExecutionHostId(repo)
      if (parseExecutionHostId(hostId)?.kind === 'ssh') {
        sshRepos.set(hostId, [...(sshRepos.get(hostId) ?? []), repo])
      }
    }
    return [
      ...inScope.map((computer) => ({
        name: computer.label,
        state: computerSessionsState(computer, reposOnComputer(repos, computer), {
          catalogHostIds,
          detectedWorktreesByRepo
        })
      })),
      ...[...sshRepos].map(([hostId, onHost]) => ({
        name: hostLabel(hostId),
        state: workspaceListsState(onHost, detectedWorktreesByRepo)
      }))
    ]
  }, [inScope, repos, repoCatalogByHost, detectedWorktreesByRepo, hostLabel])
  const overdue = useOverdue(
    states.some(({ state }) => state === 'loading'),
    activeComputer.id
  )
  const readings = useMemo(
    () =>
      groupSessionsReadings(
        states.map(({ name, state }) => ({
          name,
          state: overdue && state === 'loading' ? 'unread' : state
        }))
      ),
    [states, overdue]
  )

  const sessions = useMemo(() => {
    // Why: saved rows of a computer that is not answering are not running terminals.
    const answering = new Set(
      inScope
        .filter(({ connection }) => connection === 'connected' || connection === 'reconnecting')
        .map(({ id }) => id)
    )
    return collectComputerSessions(activeComputer, {
      repos,
      worktreesByRepo,
      detectedWorktreesByRepo,
      folderWorkspaces,
      projectGroups,
      isBotHome,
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
    isBotHome,
    liveWorkspaceIds
  ])

  const tabs = useMemo<QuiboUnplacedSessionTab[]>(
    () =>
      sessions.map(
        ({
          id,
          hostId,
          computerId,
          label,
          project,
          live,
          ownFolder,
          ticketSlug,
          path,
          remote
        }) => ({
          id,
          computerId,
          computerName:
            (parseExecutionHostId(hostId)?.kind === 'ssh'
              ? null
              : computers.find((computer) => computer.id === computerId)?.label) ??
            hostLabel(hostId),
          label,
          subtitle: isHomeFolderRepo(project) ? t('quibo.shell.nav.home', 'Home') : project,
          active: id === activeWorktreeId,
          live,
          agent: live && agentIds.has(id),
          waiting: ticketSlug !== null && waitingSlugs.has(ticketSlug),
          ticketSlug,
          ownFolder,
          work: {
            id,
            computerId,
            // An SSH server's folders are not the engine computer's.
            path: parseExecutionHostId(hostId)?.kind === 'ssh' ? null : path,
            remoteUrl: remote?.remoteUrl ?? null,
            remoteIsUpstream: remote?.remoteName === 'upstream',
            ticketId: sourceCardId(label),
            ticketSlug
          }
        })
      ),
    [sessions, computers, hostLabel, activeWorktreeId, agentIds, waitingSlugs, t]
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
    readings,
    retry
  }
}
