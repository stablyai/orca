export type MachineRow = {
  id: string
  name: string
  status: 'online' | 'offline' | 'not-claiming'
  reason: string | null
  runAgents: boolean
  agentCount: number
  /** The computer whose token this app signs in with. */
  self: boolean
}

export type Machines = {
  configured: boolean
  /** False when the app's token counts as a runner, which cannot change machines or approve. */
  person: boolean
  machines: MachineRow[]
  error: string | null
  sample?: boolean
}

export type MachineActionResult = { ok: boolean; error: string | null }

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    machines: { params: null; result: Machines }
    'machine-run-agents': {
      params: { machineId: string; runAgents: boolean }
      result: MachineActionResult
    }
  }
}
