export type NewTicketForm = {
  /** Null when tickets cannot be created; sent back so a switched organisation is refused. */
  organisation: string | null
  projects: { id: string; name: string }[]
  workflows: string[]
  sample: boolean
  error: string | null
}

export type NewTicketInput = {
  organisation: string
  projectId: string
  title: string
  body: string
  priority: string
  workflowName: string
}

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    ticketForm: { args: null; result: NewTicketForm }
    ticketCreate: { args: NewTicketInput; result: { error: string | null } }
  }
}
