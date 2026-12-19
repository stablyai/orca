import { createContext, type ComponentType } from 'react'
import type {
  AgentSessionModPaneRoster,
  AgentSessionModPlacedRow
} from '../../../../../src/shared/agent-session/mod-panes/agent-session-mod-panes'
import type { MobileModSiteStore } from './mobile-mod-site-store'
import type { MobileModSiteDrawingProps } from './MobileModSiteDrawing'

export type MobileModSites = {
  store: MobileModSiteStore
  /** Handed down, so a chat row loads none of the tree's drawing. */
  Drawing: ComponentType<MobileModSiteDrawingProps>
}

/** Null where the host offers a phone no mods. */
export const MobileModSitesContext = createContext<MobileModSites | null>(null)

/** A chat row's width in cells; read here, so a keyboard's resize redraws no row. */
export const MobileModColumnsContext = createContext(45)

/** Every row mods placed in the conversation. */
export const MobileModPlacedContext = createContext<readonly AgentSessionModPlacedRow[] | null>(
  null
)

export type MobileModPanes = {
  roster: AgentSessionModPaneRoster
  /** Moves each time the agent asks to draw that pane again. */
  revisionOf: (paneId: string) => number
}

export const MobileModPanesContext = createContext<MobileModPanes | null>(null)
