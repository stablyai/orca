import { SidebarAssistantsSection } from '@/components/assistants/SidebarAssistantsSection'
import SidebarNav from './SidebarNav'

/** The main window's search nav, then pinned assistants; the agent inbox shows neither. */
export function SidebarMainNav({
  activityInbox,
  sidebarBody
}: {
  activityInbox: boolean
  sidebarBody: string
}): React.JSX.Element {
  return (
    <>
      {/* The inbox lists only what needs you; workspace search stays with Workspaces. */}
      {activityInbox && sidebarBody === 'agents' ? null : <SidebarNav projectScoped={false} />}
      {sidebarBody === 'agents' ? null : <SidebarAssistantsSection />}
    </>
  )
}
