import type {
  QuiboMachineHealth,
  QuiboOrgSnapshot,
  QuiboOrgSummary
} from '../../../../shared/quibo/control-room-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export const ALL_MACHINES_ID = 'all'

export type QuiboSectionId =
  | 'home'
  | 'needs-you'
  | 'tasks'
  | 'agents'
  | 'factory'
  | 'workflows'
  | 'apps'
  | 'automations'

export type QuiboComputerConnection = 'connected' | 'connecting' | 'reconnecting' | 'offline'
export type QuiboComputerTransport =
  | 'local'
  | 'ssh'
  | 'tailnet'
  | 'wsl'
  | 'relay'
  | 'lan'
  | 'network'

export type QuiboComputerOption = {
  id: string
  label: string
  subtitle: string
  target: RuntimeClientTarget
  online: boolean
  connection: QuiboComputerConnection
  transport: QuiboComputerTransport
  isLocal: boolean
  isAllMachines?: boolean
  address: string | null
}

export type QuiboAutomationSummary = {
  id: string
  name: string
  subtitle: string
  active: boolean
}

export type QuiboComputerAutomation = QuiboAutomationSummary & {
  /** The repository it runs in; null for one without a project, such as a bot's. */
  repoId: string | null
}

/** Of the Claude account in use on one computer, whatever organisation uses it. */
export type QuiboClaudeLimits = {
  /** Null when unknown, also once the window reset after the reading. */
  fiveHourPercent: number | null
  fiveHourReset: string | null
  fiveHourPassed?: boolean
  weeklyPercent: number | null
  weeklyReset: string | null
  weeklyPassed?: boolean
  readAt?: number | null
  /** Read too long ago to pass for the current value. */
  old?: boolean
}

export type QuiboSprintCounts = {
  total: number
  inProgress: number
  review: number
  notStarted: number
  done: number
  open: number
  fromNotion: boolean
  fromEngine: boolean
}

export type QuiboMachineOverview = {
  computer: QuiboComputerOption
  health: QuiboMachineHealth | null
  healthChecking?: boolean
  orgs: readonly QuiboOrgSummary[]
  /** False when the list could not be read, so empty `orgs` proves nothing. */
  orgsAnswered?: boolean
  /** The list was asked for and came back or failed. */
  orgsChecked?: boolean
  /** When the list last arrived. */
  orgsReadAt?: number | null
  snapshot: QuiboOrgSnapshot | null
  /** This computer's other organisations that have something waiting on a person. */
  otherOrgSnapshots: readonly QuiboOrgSnapshot[]
  claudeLimits: QuiboClaudeLimits
}

export const QUIBO_SHELL_THEME_VARS: Record<string, string> = {
  '--background': '#0b0b0c',
  '--foreground': '#ececef',
  '--card': '#131316',
  '--card-foreground': '#ececef',
  '--popover': '#171719',
  '--popover-foreground': '#ececef',
  '--muted': '#1c1c20',
  '--muted-foreground': '#a1a1aa',
  '--accent': '#222226',
  '--accent-foreground': '#ececef',
  '--border': '#232327',
  '--input': '#232327',
  '--tab-bar': '#101012',
  '--tab-active': '#1c1c20',
  '--tab-inactive': 'transparent',
  '--tab-active-foreground': '#ececef',
  '--tab-inactive-foreground': '#6e6e77',
  '--color-tab-bar': '#101012',
  '--color-tab-active-foreground': '#ececef',
  '--color-tab-inactive-foreground': '#6e6e77',
  '--color-pill-bg': 'transparent',
  '--color-pill-hover-bg': '#18181b',
  '--color-pill-active-bg': '#1c1c20',
  '--color-pill-active-bg-unfocused-group': '#18181b',
  '--color-pill-active-fg-unfocused-group': '#a1a1aa'
}
