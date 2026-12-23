import { useEffect, useEffectEvent, useMemo, useState } from 'react'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { QuiboAgentOwner, QuiboAgentWork } from './quibo-agent-owner'
import { computerIdOfHost } from './quibo-computer-sessions'
import { listQuiboAutomationsRpc } from './quibo-runtime-client'
import type {
  QuiboAutomationSummary,
  QuiboComputerAutomation,
  QuiboComputerOption
} from './quibo-shell-types'
import { formatComputerName } from './QuiboTopBar'
import type { QuiboShellState } from './use-quibo-shell-state'

const POLL_MS = 30_000

export type QuiboOrgAutomations = {
  /** The selected organisation's. */
  items: readonly QuiboAutomationSummary[]
  /** Nothing ties these to one organisation. */
  unplaced: number
  /** Computers whose automations could not be read. */
  unread: readonly string[]
  loading: boolean
}

type Reading = { last: readonly QuiboComputerAutomation[] | null; failed: boolean }

export type QuiboAutomationsReading = {
  computers: readonly QuiboComputerOption[]
  byComputer: Readonly<Record<string, Reading>>
  /** Changes when there is another automation to place. */
  key: string
}

/** Every automation of the computers in view; an organisation cannot be asked for its own. */
export function useQuiboAutomationsReading({
  activeComputer,
  fleet
}: Pick<QuiboShellState, 'activeComputer' | 'fleet'>): QuiboAutomationsReading {
  const [byComputer, setByComputer] = useState<QuiboAutomationsReading['byComputer']>({})
  const computers = useMemo(
    () =>
      fleet
        .map(({ computer }) => computer)
        .filter(({ id }) => activeComputer.isAllMachines || id === activeComputer.id),
    [fleet, activeComputer]
  )
  const connected = computers.filter(({ connection }) => connection === 'connected')
  const connectedKey = connected.map(({ id }) => id).join()
  const read = useEffectEvent(() => {
    for (const { id, target } of connected) {
      void listQuiboAutomationsRpc(target).then(
        (last) => setByComputer((prev) => ({ ...prev, [id]: { last, failed: false } })),
        () =>
          setByComputer((prev) => ({
            ...prev,
            [id]: { last: prev[id]?.last ?? null, failed: true }
          }))
      )
    }
  })
  useEffect(() => {
    read()
    return installWindowVisibilityInterval({
      run: () => read(),
      intervalMs: POLL_MS,
      slowWhileUnfocused: true
    })
  }, [connectedKey])
  const key = computers
    .flatMap(({ id }) => byComputer[id]?.last?.map((automation) => automation.id) ?? [])
    .join()
  return useMemo(() => ({ computers, byComputer, key }), [computers, byComputer, key])
}

function automationWork(
  { id, repoId }: QuiboComputerAutomation,
  computerId: string,
  repos: readonly Repo[]
): QuiboAgentWork {
  const repo = repos.find(
    (entry) => entry.id === repoId && computerIdOfHost(getRepoExecutionHostId(entry)) === computerId
  )
  const overSsh = repo && parseExecutionHostId(getRepoExecutionHostId(repo))?.kind === 'ssh'
  return {
    id,
    computerId,
    path: repo && !overSsh ? repo.path : null,
    remoteUrl: repo?.gitRemoteIdentity?.remoteUrl ?? null,
    remoteIsUpstream: repo?.gitRemoteIdentity?.remoteName === 'upstream',
    ticketId: null,
    ticketSlug: null
  }
}

/** Sorts the automations out by the repository they run in. */
export function useQuiboOrgAutomations(
  { computers, byComputer }: QuiboAutomationsReading,
  repos: readonly Repo[],
  ownerOf: (work: QuiboAgentWork) => QuiboAgentOwner
): QuiboOrgAutomations {
  return useMemo(() => {
    const placed = computers.flatMap((computer) =>
      computer.connection === 'connected'
        ? (byComputer[computer.id]?.last ?? []).map((automation) => ({
            computer,
            automation,
            owner: ownerOf(automationWork(automation, computer.id, repos))
          }))
        : []
    )
    return {
      items: placed
        .filter(({ owner }) => owner === 'org')
        .map(({ computer, automation: { id, name, subtitle, active } }) => ({
          id: `${computer.id}:${id}`,
          name,
          subtitle:
            computers.length > 1 ? `${subtitle} · ${formatComputerName(computer.label)}` : subtitle,
          active
        })),
      unplaced: placed.filter(({ owner }) => owner === 'unknown').length,
      unread: computers
        .filter(
          ({ id, connection }) =>
            byComputer[id]?.failed || connection === 'offline' || connection === 'reconnecting'
        )
        .map(({ label }) => formatComputerName(label)),
      loading: computers.some(
        ({ id, connection }) =>
          connection === 'connecting' || (connection === 'connected' && !byComputer[id])
      )
    }
  }, [computers, byComputer, repos, ownerOf])
}
