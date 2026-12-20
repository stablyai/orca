import type { ILink, Terminal } from '@xterm/xterm'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

export type TerminalUrlPreview = {
  contentRef: React.RefObject<HTMLDivElement | null>
  href: string
  hostId: ExecutionHostId
  runtimeEnvironmentId: string | null
  left: number
  top: number
  height: number
  dismiss: () => void
  keepOpen: () => void
}

type HoverEvent = MouseEvent & { sourceCapabilities?: { firesTouchEvents: boolean } | null }

type UrlHover = {
  hover: (event: HoverEvent, href: string, range: ILink['range']) => void
  leave: () => void
}

export type TerminalUrlHandlers = Pick<ILink, 'activate'> & UrlHover

// Both link providers outlive the visible pane's React overlay.
export const terminalUrlHovers = new WeakMap<Terminal, UrlHover>()
