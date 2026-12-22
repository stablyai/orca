export type TicketActionSet = {
  launch: boolean
  approvalId: string | null
  /** A step waits for approval, but this app's token is a runner's and cannot give it. */
  approvalBlocked: boolean
  /** Machines this ticket may be allowed on once. */
  allowOnce: { id: string; name: string }[]
  /** Two machines ran the ticket; a person keeps the result or queues it again. */
  conflict?: boolean
}

export type EngineActions = {
  /** Sent back with every action, so a stale board cannot act on another org. */
  organisation: string
  online: boolean
  /** By card id. Kept from the last answer while offline. */
  tickets: Record<string, TicketActionSet>
  error: string | null
}

export type EngineActionResult = { ok: boolean; error: string | null }

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    'engine-actions': { params: { ticketIds: string[] }; result: EngineActions }
    'engine-launch': {
      params: { ticketId: string; organisation: string }
      result: EngineActionResult
    }
    'engine-approve': {
      params: {
        ticketId: string
        organisation: string
        approvalId: string
        approved: boolean
        /** Only with a rejection. */
        note?: string
      }
      result: EngineActionResult
    }
    'engine-resolve-conflict': {
      params: { ticketId: string; organisation: string; status: 'done' | 'open' }
      result: EngineActionResult
    }
    'engine-allow-machine': {
      params: { ticketId: string; organisation: string; machineId: string }
      result: EngineActionResult
    }
  }
}
