import type React from 'react'
import { useMemo, useState } from 'react'
import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { botOfHomeWorkspace } from '../../../../shared/bots/bot-homes'
import type { QuiboCloudSession } from '../../../../shared/quibo/cloud-session'
import type { QuiboOrgSnapshot, QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import type { QuiboAgentOwner } from './quibo-agent-owner'
import { QuiboAgentComputers } from './QuiboAgentComputers'
import { QuiboAgentSession } from './QuiboAgentSession'
import { QuiboStandingAgents } from './QuiboStandingAgents'
import { QuiboTicketWorkers } from './QuiboTicketWorkers'
import type { QuiboSessionsReading } from './quibo-computer-sessions'
import { QuiboSessionsNotice } from './QuiboSessionsNotice'
import { pipelineComputers } from './quibo-pipeline-computers'
import type { QuiboComputerOption, QuiboMachineOverview, QuiboSectionId } from './quibo-shell-types'
import { groupTicketWorkers, type QuiboComputerCloudSession } from './quibo-ticket-workers'
import type { QuiboStandingSession } from './quibo-standing-sessions'
import type { QuiboCloudSessionsByComputer } from './use-quibo-cloud-sessions'
import { standingRoleName } from './use-quibo-standing-sessions'

export type QuiboSessionTab = {
  id: string
  label: string
  subtitle: string
  active: boolean
  /** A terminal is open in it. */
  live: boolean
  /** An agent runs in one of its terminals, not only a shell. */
  agent: boolean
  /** Its ticket's agent waits for a person, so it is not counted as running. */
  waiting: boolean
  /** Engine ticket slug (`ticket-<n>-<id>`) of the session's workspace, when it runs one. */
  ticketSlug: string | null
  /** The project's own folder, not a workspace made from it for one task. */
  ownFolder: boolean
  owner: QuiboAgentOwner
  /** The computer it is reached through. */
  computerId: string
  /** Where it runs: that computer, or the SSH server behind it. */
  computerName: string
}

type QuiboAgentsViewProps = {
  activeComputer: QuiboComputerOption
  activeOrg: QuiboOrgSummary | null
  snapshot: QuiboOrgSnapshot | null
  fleet?: readonly QuiboMachineOverview[]
  sessionTabs: readonly QuiboSessionTab[]
  /** The sessions among them that are the organisation's standing agents. */
  standing: readonly QuiboStandingSession[]
  onOpenStanding: (agent: QuiboStandingSession) => void
  /** The computers whose sessions are not known, or not yet. */
  sessionsReadings?: readonly QuiboSessionsReading[]
  onRetrySessions?: () => void
  cloudSessions: QuiboCloudSessionsByComputer
  /** The cloud sessions of the computers in scope, each with whose it is. */
  placedCloudSessions: readonly QuiboComputerCloudSession[]
  /** Titles of the organisation's source cards. */
  cardTitles: readonly string[]
  /** The sidebar's and the status bar's own numbers. */
  runningAgentsCount: number
  waitingAgentsCount: number
  /** The Agents screen is on, whichever of its two panes shows. */
  visible: boolean
  /** One agent's terminal or chat instead of the lists. */
  sessionOpen: boolean
  onShowSession: () => void
  onShowList: () => void
  onOpenBotSettings: () => void
  onSelectComputer?: (hostId: string) => void
  onSelectOrg?: (orgName: string) => void
  onSelectSession: (id: string) => void
  onOpenCloudSession: (session: QuiboCloudSession) => void
  onTeleport: (session: QuiboCloudSession, computer: QuiboComputerOption) => void
  onNewSession: () => void
  onNavigate: (section: QuiboSectionId) => void
  terminalSlot: React.ReactNode
}

const EMPTY_FLEET: readonly QuiboMachineOverview[] = []

const NO_READINGS: readonly QuiboSessionsReading[] = []
const NO_COMPUTERS: ReturnType<typeof pipelineComputers> = []

export function QuiboAgentsView({
  activeComputer,
  activeOrg,
  snapshot,
  fleet = EMPTY_FLEET,
  sessionTabs,
  standing,
  onOpenStanding,
  sessionsReadings = NO_READINGS,
  onRetrySessions,
  cloudSessions,
  placedCloudSessions,
  cardTitles,
  runningAgentsCount,
  waitingAgentsCount,
  visible,
  sessionOpen,
  onShowSession,
  onShowList,
  onOpenBotSettings,
  onSelectComputer,
  onSelectOrg,
  onSelectSession,
  onOpenCloudSession,
  onTeleport,
  onNewSession,
  onNavigate,
  terminalSlot
}: QuiboAgentsViewProps): React.JSX.Element {
  const t = useTranslate()
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const bot = botOfHomeWorkspace(useBots(useBotsEnabled()), activeWorktreeId)
  const activeTabId = useAppStoreKey('activeTabId')
  const openStanding = standing.find(
    ({ session, tabId }) => session.active && tabId === activeTabId
  )
  // Mounted from the first visit on, so an open dialog survives the switch to a session.
  const [visited, setVisited] = useState(false)
  if (visible && !visited) {
    setVisited(true)
  }
  const computers = useMemo(
    () =>
      activeOrg ? pipelineComputers({ activeComputer, activeOrg, snapshot, fleet }) : NO_COMPUTERS,
    [activeComputer, activeOrg, snapshot, fleet]
  )
  const { groups, withoutTicket } = useMemo(() => {
    const orgsOf = (id: string): readonly QuiboOrgSummary[] =>
      fleet.find((entry) => entry.computer.id === id)?.orgs ?? []
    return groupTicketWorkers({
      readings: computers.map((reading) => ({
        computer: reading.computer,
        snapshot: reading.snapshot,
        onlyThisOrg: orgsOf(reading.computer.id).length === 1
      })),
      sessions: sessionTabs.filter(({ id }) => !standing.some(({ session }) => session.id === id)),
      cloudSessions: placedCloudSessions,
      cardTitles
    })
  }, [computers, fleet, sessionTabs, standing, placedCloudSessions, cardTitles])
  const cloudCount = groups
    .flatMap(({ workers }) => workers)
    .concat(withoutTicket)
    .filter(({ cloud, ownerUnknown }) => cloud && !ownerUnknown).length
  const counts = [
    t('quibo.shell.agents.runningCount', '{{count}} agents running', {
      count: runningAgentsCount,
      defaultValue_one: '{{count}} agent running'
    }),
    waitingAgentsCount > 0
      ? t('quibo.shell.agents.waitingCount', '{{count}} waiting', { count: waitingAgentsCount })
      : null,
    cloudCount > 0
      ? t('quibo.shell.agents.cloudCount', '{{count}} unfinished cloud sessions', {
          count: cloudCount,
          defaultValue_one: '{{count}} unfinished cloud session'
        })
      : null
  ]
  // The open one stays, or its terminal would show without a tab.
  const shownTabs = sessionTabs.filter(({ owner, active }) => owner !== 'other' || active)
  const ticket =
    groups.find((group) => group.workers.some((worker) => worker.session?.active))?.ticket ?? null

  return (
    <div
      data-testid="quibo-agents-view"
      className="flex min-h-0 flex-1 overflow-hidden bg-background text-foreground"
    >
      <div
        data-testid="quibo-agents-list"
        className={
          sessionOpen ? 'hidden' : 'min-h-0 min-w-0 flex-1 overflow-y-auto p-5 scrollbar-sleek'
        }
      >
        <div className="mx-auto flex max-w-[960px] flex-col gap-6">
          <div>
            <h1 className="text-lg font-semibold">{t('quibo.shell.nav.agents', 'Agents')}</h1>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {[activeOrg?.name, activeComputer.label].filter(Boolean).join(' · ')}
            </p>
            <p
              data-testid="quibo-agents-counts"
              className="mt-0.5 text-xs text-muted-foreground tabular-nums"
            >
              {counts.filter(Boolean).join(' · ')}
            </p>
          </div>
          {visited ? (
            <QuiboStandingAgents
              standing={standing}
              onOpenStanding={onOpenStanding}
              onOpened={onShowSession}
              onOpenBotSettings={onOpenBotSettings}
            />
          ) : null}
          {sessionsReadings.map((reading) => (
            <QuiboSessionsNotice key={reading.state} reading={reading} onRetry={onRetrySessions} />
          ))}
          <QuiboTicketWorkers
            groups={groups}
            withoutTicket={withoutTicket}
            computers={computers}
            hasOrganisation={activeOrg !== null}
            onOpenSession={onSelectSession}
            onOpenCloudSession={onOpenCloudSession}
            onTeleport={onTeleport}
            action={
              <Button variant="outline" size="xs" onClick={onNewSession}>
                <Plus />
                {t('quibo.shell.agents.newSession', 'New session')}
              </Button>
            }
          />
          <QuiboAgentComputers
            fleet={fleet}
            activeComputerId={activeComputer.id}
            activeOrgName={activeOrg?.name ?? null}
            cloudSessions={cloudSessions}
            onSelectComputer={(id) => onSelectComputer?.(id)}
            onSelectOrg={(name) => onSelectOrg?.(name)}
          />
        </div>
      </div>
      {/* Hidden, not unmounted: the terminals live in here. */}
      <div className={sessionOpen ? 'flex min-h-0 min-w-0 flex-1' : 'hidden'}>
        <QuiboAgentSession
          activeOrg={activeOrg}
          sessionTabs={shownTabs}
          ticket={ticket}
          agentName={bot?.name ?? (openStanding ? standingRoleName(t, openStanding.role) : null)}
          hasWorkspace={activeWorktreeId !== null}
          onBack={onShowList}
          onSelectSession={onSelectSession}
          onNewSession={onNewSession}
          onNavigate={onNavigate}
          terminalSlot={terminalSlot}
        />
      </div>
    </div>
  )
}
