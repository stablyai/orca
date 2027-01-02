import { createContext, useContext, type RefObject } from 'react'
import type { HostInstance } from 'react-native'
import type { ComposerSourceState } from '../source-selection/use-composer-source-state'
import type { DrawerPosition } from '../../components/bottom-drawer/use-bottom-drawer-drag'

/** The computer the launcher works on, picked in the launcher itself. */
export type LauncherMachine = {
  label: string
  /** The phone's computers, this one too, in an order a pick doesn't change. */
  paired: readonly {
    id: string
    here: boolean
    label: string
    /** Tells it from another of the same name. */
    detail?: string
    offline: boolean
    onPick: () => void
  }[]
  open: boolean
  /** Another one is being opened. */
  switching: boolean
  anchorRef: RefObject<HostInstance | null>
  onOpen: () => void
  onClose: () => void
}

/** What stays put while the launcher moves from one computer to another. */
export type LauncherFrame = {
  position: DrawerPosition
  /** Null where there is no other computer to pick. */
  machine: LauncherMachine | null
  /** The project follows to a computer that has it too; `initial` applies once on open. */
  project: {
    carried: string | null
    initial?: string | null
    onConsumeInitial?: () => void
    onShown: (project: string | null) => void
  }
  /** So do its typed name and its issue. */
  source: {
    carried: ComposerSourceState | null
    onShown: (source: ComposerSourceState) => void
  }
  /** The workspace stays with its computer, for coming back to it. */
  place: { last: (hostId: string) => string; onShown: (hostId: string, place: string) => void }
}

/** Null in a page, whose launcher belongs to the computer that serves it. */
export const LauncherFrameContext = createContext<LauncherFrame | null>(null)

export const useLauncherFrame = () => useContext(LauncherFrameContext)
