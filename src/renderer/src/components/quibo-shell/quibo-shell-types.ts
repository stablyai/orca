import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export type QuiboSectionId = 'home' | 'needs-you' | 'tasks' | 'agents' | 'automations' | 'settings'

export type QuiboComputerOption = {
  id: string
  label: string
  subtitle: string
  target: RuntimeClientTarget
  online: boolean
  isLocal: boolean
  address: string | null
}

export type QuiboAutomationSummary = {
  id: string
  name: string
  subtitle: string
  active: boolean
}

export type QuiboClaudeLimits = {
  fiveHourPercent: number | null
  fiveHourReset: string | null
  weeklyPercent: number | null
  weeklyReset: string | null
}

export type QuiboSprintCounts = {
  total: number
  inProgress: number
  review: number
  notStarted: number
  done: number
}
