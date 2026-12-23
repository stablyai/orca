import type React from 'react'
import { QuiboSidebarAgents } from './QuiboSidebarAgents'
import { QuiboSidebarApps } from './QuiboSidebarApps'
import type { QuiboSessionsReading } from './quibo-computer-sessions'
import type { QuiboOrgApps } from './quibo-org-apps'
import type { QuiboOpenApp } from './use-quibo-open-app'
import type { QuiboShellState } from './use-quibo-shell-state'
import type { useQuiboStandingSessions } from './use-quibo-standing-sessions'
import type { QuiboWorkspaceView } from './use-quibo-workspace-view'

/** What the sidebar lists below its sections: the standing agents, then the organisation's apps. */
export function QuiboSidebarLists({
  state: { activeOrg, setSection },
  agents: { standing, openStanding },
  sessionsReadings,
  sessionVisible,
  view: { showSession, showList },
  apps,
  openApp
}: {
  state: Pick<QuiboShellState, 'activeOrg' | 'setSection'>
  agents: ReturnType<typeof useQuiboStandingSessions>
  sessionsReadings: readonly QuiboSessionsReading[]
  sessionVisible: boolean
  view: Pick<QuiboWorkspaceView, 'showSession' | 'showList'>
  apps: QuiboOrgApps
  openApp: QuiboOpenApp
}): React.JSX.Element {
  return (
    <>
      <QuiboSidebarAgents
        standing={standing}
        sessionsReadings={sessionsReadings}
        sessionVisible={sessionVisible}
        onOpenStanding={openStanding}
        onBotOpened={() => {
          showSession()
          setSection('agents')
        }}
        onOpenAgents={() => {
          showList()
          setSection('agents')
        }}
      />
      {activeOrg ? (
        <QuiboSidebarApps
          apps={apps}
          openAppId={openApp.id}
          onOpenApp={openApp.open}
          onOpenApps={() => setSection('apps')}
        />
      ) : null}
    </>
  )
}
