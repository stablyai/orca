import React from 'react'
import { Cloud, Laptop, Monitor, Server, type LucideIcon } from 'lucide-react'
import type { HostSidebarIconName } from '../../../../../shared/execution-host/appearance/host-sidebar-appearance'

const ICONS: Record<HostSidebarIconName, LucideIcon> = {
  server: Server,
  laptop: Laptop,
  monitor: Monitor,
  cloud: Cloud
}

export function HostSidebarIcon({
  name,
  className
}: {
  name: HostSidebarIconName
  className?: string
}): React.JSX.Element {
  return React.createElement(ICONS[name], { className, 'aria-hidden': true })
}
