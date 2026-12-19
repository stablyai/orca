export type MachineRow = {
  id: string
  name: string
  status: 'online' | 'offline' | 'not-claiming'
  reason: string | null
  runAgents: boolean
  agentCount: number
}

export type Machines = { configured: boolean; machines: MachineRow[]; error: string | null }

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
