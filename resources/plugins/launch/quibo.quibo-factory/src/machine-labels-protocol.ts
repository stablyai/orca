/** Keyed by card id or worker name. */
export type MachineLabels = { labels: Record<string, string> }

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    'machine-labels': { params: null; result: MachineLabels }
  }
}
