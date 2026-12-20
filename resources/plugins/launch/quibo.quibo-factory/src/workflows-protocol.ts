export type RunnerKind = 'local-only' | 'cloud-only' | 'any' | 'machine'

export type WorkflowView = {
  name: string
  steps: { name: string; needsApproval: boolean }[]
  runner: { kind: RunnerKind; machineId?: string }
  requiredSecrets: string[]
  disabled?: boolean
}

export type WorkflowsView = {
  /** Host of the engine URL, which stands for the organisation; null when none is set. */
  organisation: string | null
  workflows: WorkflowView[]
  machines: { id: string; name: string }[]
  error: string | null
  sample?: boolean
}

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    workflows: { input: Record<string, never>; output: WorkflowsView }
    workflowSave: {
      input: { organisation: string; create: boolean; workflow: WorkflowView }
      output: { error: string | null }
    }
  }
}
