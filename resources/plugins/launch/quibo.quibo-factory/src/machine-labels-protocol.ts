export type MachineLabels = {
  /** Keyed by card id; null when the engine did not answer. */
  labels: Record<string, string> | null
  /** This machine, where local workers run. */
  here: string
}

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    'machine-labels': { params: null; result: MachineLabels }
  }
}
