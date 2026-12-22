import type React from 'react'
import { useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboCloudSession } from '../../../../shared/quibo/cloud-session'
import { waitsForPerson } from '../../../../shared/quibo/waiting-agents'
import { QuiboAgentPlaceBadge } from './QuiboAgentPlaceBadge'
import { QuiboAgentWaitingBadge } from './QuiboAgentWaitingBadge'
import { QuiboCloudSessionList } from './QuiboCloudSessionList'
import {
  computerDotClass,
  computerEngineLabel,
  computerEngineState
} from './quibo-computer-connection'
import {
  ALL_MACHINES_ID,
  type QuiboComputerOption,
  type QuiboMachineOverview
} from './quibo-shell-types'
import { formatComputerName } from './QuiboTopBar'
import type { QuiboCloudSessionsByComputer } from './use-quibo-cloud-sessions'

export type FleetSessionEntry = {
  id: string
  label: string
  active: boolean
  live: boolean
  /** Its ticket's agent waits for a person. */
  waiting?: boolean
}

type QuiboFleetTreeProps = {
  fleet: readonly QuiboMachineOverview[]
  activeHostId: string
  activeOrgName: string | null
  sessionTabs: readonly FleetSessionEntry[]
  cloudSessions: QuiboCloudSessionsByComputer
  onSelectComputer: (hostId: string) => void
  onSelectOrg: (orgName: string) => void
  onSelectSession: (sessionId: string) => void
  onOpenCloudSession: (session: QuiboCloudSession) => void
  onTeleport: (session: QuiboCloudSession, computer: QuiboComputerOption) => void
}

function ticketGlyph(status: string): { symbol: string; tone: string } {
  if (status === 'done') {
    return { symbol: '✓', tone: 'text-[#34d399]' }
  }
  if (status === 'running' || status === 'stopping') {
    return { symbol: '○', tone: 'text-[#34d399]' }
  }
  if (waitsForPerson(status)) {
    return { symbol: '○', tone: 'text-[#fbbf24]' }
  }
  if (status === 'failed' || status === 'blocked') {
    return { symbol: '×', tone: 'text-[#f87171]' }
  }
  return { symbol: '·', tone: 'text-[#6e6e77]' }
}

export function QuiboFleetTree({
  fleet,
  activeHostId,
  activeOrgName,
  sessionTabs,
  cloudSessions,
  onSelectComputer,
  onSelectOrg,
  onSelectSession,
  onOpenCloudSession,
  onTeleport
}: QuiboFleetTreeProps): React.JSX.Element {
  const t = useTranslate()
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const toggle = (key: string): void => setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }))

  return (
    <aside
      data-testid="quibo-fleet-tree"
      className="flex w-[256px] shrink-0 flex-col border-r border-[#232327] bg-[#0e0e10] font-mono text-[12px] text-[#c4c4cc] select-none"
    >
      <div className="flex h-[38px] shrink-0 items-center justify-between border-b border-[#232327] px-3">
        <span className="text-[11px] font-semibold tracking-[0.06em] text-[#a1a1aa] uppercase">
          {t('quibo.shell.fleet.title', 'Fleet tree')}
        </span>
        <span className="text-[10.5px] text-[#6e6e77]">
          {t('quibo.shell.fleet.hosts', '{{count}} hosts', {
            count: fleet.length,
            defaultValue_one: '{{count}} host'
          })}
        </span>
      </div>

      <div className="flex-1 overflow-y-auto scrollbar-sleek px-2 py-2">
        {fleet.map((entry) => {
          const machineKey = `m:${entry.computer.id}`
          const isOpen = !collapsed[machineKey]
          const machineLabel = entry.computer.isLocal
            ? t('quibo.shell.fleet.localMachine', 'Local ({{machine}})', {
                machine: formatComputerName(entry.health?.hostname || entry.computer.label)
              })
            : formatComputerName(entry.health?.hostname || entry.computer.label)
          const isSelectedMachine = activeHostId === entry.computer.id
          const visibleTickets = (entry.snapshot?.tickets ?? [])
            .filter((ticket) => ticket.status !== 'cancelled')
            .slice(0, 10)
          const claims = entry.snapshot?.claims ?? []
          const machineCloudSessions = cloudSessions[entry.computer.id] ?? []
          const engineState = computerEngineState(
            entry.computer.connection,
            entry.health?.engineOnline ?? false,
            entry.healthChecking ?? false
          )

          return (
            <div key={entry.computer.id} className="mb-2">
              <div className="flex items-center gap-1 rounded px-1.5 py-1 hover:bg-[#18181c]">
                <button
                  type="button"
                  onClick={() => toggle(machineKey)}
                  aria-label={t('quibo.shell.fleet.toggle', 'Toggle {{name}}', {
                    name: machineLabel
                  })}
                  className="text-[#6e6e77] hover:text-[#ececef]"
                >
                  {isOpen ? (
                    <ChevronDown className="size-3.5" />
                  ) : (
                    <ChevronRight className="size-3.5" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => onSelectComputer(entry.computer.id)}
                  className={`flex min-w-0 flex-1 items-center justify-between gap-2 text-left ${
                    isSelectedMachine ? 'font-semibold text-[#ececef]' : 'text-[#d4d4dc]'
                  }`}
                >
                  <span className="truncate">{machineLabel}</span>
                  <span
                    className={`size-2 shrink-0 rounded-full ${computerDotClass(entry.computer.connection)}`}
                  />
                </button>
              </div>

              {isOpen ? (
                <div className="mt-0.5 ml-3 border-l border-[#232327] pl-2">
                  {(isSelectedMachine ||
                    (activeHostId === ALL_MACHINES_ID && entry.computer.isLocal)) &&
                  sessionTabs.length > 0 ? (
                    <div className="mb-1">
                      {sessionTabs.map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => onSelectSession(tab.id)}
                          className={`flex w-full items-center gap-1.5 rounded px-1.5 py-0.5 text-left transition-colors ${
                            tab.active
                              ? 'bg-[#1f1f26] text-[#ececef]'
                              : 'text-[#a1a1aa] hover:bg-[#18181c] hover:text-[#ececef]'
                          }`}
                        >
                          <span
                            className={
                              !tab.live
                                ? 'text-[#f87171]'
                                : tab.waiting
                                  ? 'text-[#fbbf24]'
                                  : 'text-[#34d399]'
                            }
                          >
                            {tab.live ? '○' : '×'}
                          </span>
                          <span className="min-w-0 flex-1 truncate">{tab.label}</span>
                          {tab.waiting ? <QuiboAgentWaitingBadge /> : null}
                          <QuiboAgentPlaceBadge place="local" />
                        </button>
                      ))}
                    </div>
                  ) : null}

                  {machineCloudSessions.length > 0 ? (
                    <QuiboCloudSessionList
                      sessions={machineCloudSessions}
                      onOpen={onOpenCloudSession}
                      onTeleport={(session) => onTeleport(session, entry.computer)}
                    />
                  ) : null}

                  {entry.orgs.map((org) => {
                    const orgKey = `o:${entry.computer.id}:${org.name}`
                    const orgOpen = !collapsed[orgKey]
                    const isOrgSelected = activeOrgName === org.name
                    const isSnapshotOrg = entry.snapshot?.org.name === org.name

                    return (
                      <div key={org.id} className="mt-1">
                        <div className="flex items-center gap-1 rounded px-1 py-0.5 hover:bg-[#18181c]">
                          <button
                            type="button"
                            onClick={() => toggle(orgKey)}
                            aria-label={t('quibo.shell.fleet.toggle', 'Toggle {{name}}', {
                              name: org.name
                            })}
                            className="text-[#6e6e77] hover:text-[#ececef]"
                          >
                            {orgOpen ? (
                              <ChevronDown className="size-3" />
                            ) : (
                              <ChevronRight className="size-3" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onSelectComputer(entry.computer.id)
                              onSelectOrg(org.name)
                            }}
                            className={`truncate text-left text-[11px] tracking-[0.04em] uppercase ${
                              isOrgSelected ? 'font-semibold text-[#ececef]' : 'text-[#a1a1aa]'
                            }`}
                          >
                            {org.name}
                          </button>
                        </div>

                        {orgOpen && isSnapshotOrg ? (
                          <div className="mt-0.5 ml-2.5 border-l border-[#232327] pl-2">
                            {claims.map((claim) => (
                              <div
                                key={claim.ticketId}
                                title={`${claim.cardId} · ${claim.role ?? claim.machineName}`}
                                className="flex items-center gap-1.5 px-1 py-0.5 text-[#d4d4dc]"
                              >
                                <span
                                  className={
                                    waitsForPerson(claim.status)
                                      ? 'text-[#fbbf24]'
                                      : 'text-[#34d399]'
                                  }
                                >
                                  ○
                                </span>
                                <span className="text-[#7db4fb]">◆</span>
                                <span className="min-w-0 flex-1 truncate">
                                  {claim.cardId} · {claim.role ?? claim.machineName}
                                </span>
                                {waitsForPerson(claim.status) ? <QuiboAgentWaitingBadge /> : null}
                                <QuiboAgentPlaceBadge place="local" />
                              </div>
                            ))}
                            {visibleTickets.map((ticket) => {
                              const glyph = ticketGlyph(ticket.status)
                              return (
                                <div
                                  key={ticket.id}
                                  title={`${ticket.cardId} — ${ticket.title}`}
                                  className="flex items-center gap-1.5 px-1 py-0.5 text-[#a1a1aa]"
                                >
                                  <span className={glyph.tone}>{glyph.symbol}</span>
                                  <span className="truncate">
                                    {ticket.cardId} {ticket.title}
                                  </span>
                                </div>
                              )
                            })}
                            {claims.length === 0 && visibleTickets.length === 0 ? (
                              <div className="px-1 py-0.5 text-[11px] text-[#52525b]">
                                {t('quibo.shell.fleet.idle', '· idle')}
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    )
                  })}

                  {entry.orgs.length === 0 &&
                  (!(
                    isSelectedMachine ||
                    (activeHostId === ALL_MACHINES_ID && entry.computer.isLocal)
                  ) ||
                    sessionTabs.length === 0) ? (
                    <div className="px-1.5 py-0.5 text-[11px] text-[#52525b]">
                      {engineState === 'online' || engineState === 'offline'
                        ? t('quibo.shell.fleet.noOrgs', '· no orgs')
                        : computerEngineLabel(engineState, t)}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          )
        })}
      </div>
    </aside>
  )
}
