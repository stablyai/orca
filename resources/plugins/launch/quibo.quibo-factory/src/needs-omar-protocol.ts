// The "Needs Omar" queue and worker contract.
export type NeedsOmarItem = {
  key: string
  reason: 'escalation' | 'approval' | 'merge' | 'spec' | 'blocked' | 'goal'
  title: string
  detail: string
  ticket: string
}

export type NeedsOmar = { items: NeedsOmarItem[]; total: number; warnings: string[] }

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    'needs-omar': { input: null; output: NeedsOmar }
  }
}
