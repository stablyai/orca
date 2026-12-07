import React from 'react'
import { SidebarBotsSection } from './SidebarBotsSection'

/** Scoped sidebar for a popped-out bot window: uses the real Bots section bar and list, scoped to this window. */
export default function BotWindowSidebar({
  onOpenBot
}: {
  onOpenBot: () => void
}): React.JSX.Element {
  return <SidebarBotsSection onOpenBot={onOpenBot} windowScoped />
}
