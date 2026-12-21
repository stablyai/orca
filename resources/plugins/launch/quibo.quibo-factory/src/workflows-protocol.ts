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

/** The org-config checkout (git), read only; `configured` is false until an org library folder is set. */
export type OrgConfigView = {
  configured: boolean
  workflows: { name: string; steps: { id: string; role: string; gate: boolean }[] }[]
  rolePacks: {
    role: string
    skills: string[]
    tools: string[]
    model: string | null
    environment: string | null
  }[]
  skills: { title: string; path: string; summary: string }[]
  agents: { title: string; path: string; summary: string }[]
  error: string | null
  sample?: boolean
}

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    workflows: { input: Record<string, never>; output: WorkflowsView }
    orgConfig: { input: Record<string, never>; output: OrgConfigView }
    workflowSave: {
      input: { organisation: string; create: boolean; workflow: WorkflowView }
      output: { error: string | null }
    }
  }
}
