export type HealthStatus = 'ok' | 'degraded' | 'down'

export type Component = {
  component: string
  status: HealthStatus
  latencyMs?: number
  detail?: string
  beatAt?: number
}

export type Health = {
  /** Null when no project is selected. */
  project: string | null
  components: Component[]
  error: string | null
}

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    health: { input: null; output: Health }
  }
}
