import type React from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { claimWaits } from '../../../../shared/quibo/waiting-agents'
import { isFinishedCloudSession } from './quibo-agent-owner'
import { QuiboAgentWaitingBadge } from './QuiboAgentWaitingBadge'
import { QuiboAgentsSection } from './QuiboAgentsSection'
import {
  computerDotClass,
  computerEngineLabel,
  computerEngineState
} from './quibo-computer-connection'
import type { QuiboMachineOverview } from './quibo-shell-types'
import { formatComputerName } from './QuiboTopBar'
import type { QuiboCloudSessionsByComputer } from './use-quibo-cloud-sessions'

/** Every computer, also the offline ones, and the way to its agents. */
export function QuiboAgentComputers({
  fleet,
  activeComputerId,
  activeOrgName,
  cloudSessions,
  onSelectComputer,
  onSelectOrg
}: {
  fleet: readonly QuiboMachineOverview[]
  activeComputerId: string
  activeOrgName: string | null
  cloudSessions: QuiboCloudSessionsByComputer
  onSelectComputer: (computerId: string) => void
  onSelectOrg: (orgName: string) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (fleet.length === 0) {
    return null
  }
  return (
    <QuiboAgentsSection
      testId="quibo-agent-computers"
      title={t('quibo.shell.agents.computers', 'Computers')}
    >
      <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
        {fleet.map((entry) => {
          const { computer, health, orgs, snapshot } = entry
          const claims = snapshot?.claims ?? []
          const waiting = claims.filter((claim) => claimWaits(claim.status)).length
          const cloud = (cloudSessions[computer.id] ?? []).filter(
            ({ status }) => !isFinishedCloudSession(status)
          ).length
          const connected = computer.connection === 'connected'
          const facts = [
            computerEngineLabel(
              computerEngineState(
                computer.connection,
                health?.engineOnline ?? false,
                entry.healthChecking ?? false
              ),
              t
            ),
            connected && entry.orgsAnswered === false && !entry.healthChecking
              ? t('quibo.shell.agents.orgsUnread', 'Could not read its organisations')
              : null,
            snapshot && claims.length > 0
              ? t('quibo.shell.agents.computerAgents', '{{org}}: {{count}} on tickets', {
                  org: snapshot.org.name,
                  count: claims.length
                })
              : null,
            cloud > 0
              ? t(
                  'quibo.shell.agents.computerCloudAll',
                  '{{count}} unfinished cloud sessions in all organisations',
                  {
                    count: cloud,
                    defaultValue_one: '{{count}} unfinished cloud session in all organisations'
                  }
                )
              : null
          ].filter(Boolean)
          const selected = computer.id === activeComputerId
          return (
            <li
              key={computer.id}
              data-computer={computer.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3.5 py-2"
            >
              <button
                type="button"
                aria-pressed={selected}
                onClick={() => onSelectComputer(computer.id)}
                className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md py-0.5 text-left outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span
                  className={`size-2 shrink-0 rounded-full ${computerDotClass(computer.connection)}`}
                />
                <span className={`truncate text-[13px] ${selected ? 'font-semibold' : ''}`}>
                  {formatComputerName(health?.hostname || computer.label)}
                </span>
                <span className="truncate text-xs text-muted-foreground">{facts.join(' · ')}</span>
              </button>
              {waiting > 0 ? <QuiboAgentWaitingBadge count={waiting} /> : null}
              {orgs.map((org) => (
                <Button
                  key={org.id}
                  variant={selected && org.name === activeOrgName ? 'secondary' : 'ghost'}
                  size="xs"
                  className="max-w-48"
                  onClick={() => {
                    onSelectComputer(computer.id)
                    onSelectOrg(org.name)
                  }}
                >
                  <span className="truncate">{org.name}</span>
                </Button>
              ))}
            </li>
          )
        })}
      </ul>
    </QuiboAgentsSection>
  )
}
