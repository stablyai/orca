export type EngineActions = {
  launch: boolean
  approvalId: string | null
  /** Machines this ticket may be allowed on once. */
  allowOnce: { id: string; name: string }[]
}

export type EngineActionResult = { ok: boolean; error: string | null }

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    'engine-actions': { params: { ticketId: string }; result: EngineActions }
    'engine-launch': {
      params: { ticketId: string; machineId: string | null }
      result: EngineActionResult
    }
    'engine-approve': {
      params: { ticketId: string; approvalId: string; approved: boolean }
      result: EngineActionResult
    }
    'engine-allow-machine': {
      params: { ticketId: string; machineId: string }
      result: EngineActionResult
    }
  }
}
