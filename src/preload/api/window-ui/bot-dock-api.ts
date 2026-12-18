import type {
  BotDockAnswer,
  BotDockOpenRequest,
  BotDockPictures,
  BotDockSnapshot
} from '../../../shared/bots/bot-dock-snapshot'

export type BotDockApi = {
  /** Main window: show the dock while the setting is on (a no-op otherwise). */
  open: () => Promise<void>
  /** Main window: put the dock away. */
  close: () => Promise<void>
  publishSnapshot: (snapshot: BotDockSnapshot) => Promise<void>
  publishPictures: (pictures: BotDockPictures) => Promise<void>
  /** Main window: open a bot the dock was clicked on. */
  onOpenBot: (callback: (request: BotDockOpenRequest) => void) => () => void
  /** Dock: replay the last snapshot and pictures. */
  requestSnapshot: () => Promise<void>
  onSnapshot: (callback: (snapshot: BotDockSnapshot) => void) => () => void
  onPictures: (callback: (pictures: BotDockPictures) => void) => () => void
  /** Dock: widen to show names while the pointer is on it. */
  setExpanded: (expanded: boolean) => Promise<void>
  openBot: (request: BotDockOpenRequest) => Promise<void>
  /** Dock: answer what a bot waits on. */
  answer: (answer: BotDockAnswer) => Promise<void>
  /** Main window: answer what the dock relays. */
  onAnswer: (callback: (answer: BotDockAnswer) => void) => () => void
  /** False where Orca can't keep a window at a screen edge (Linux on Wayland). */
  supported: () => Promise<boolean>
}
