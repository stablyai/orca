export type PanelTone = 'neutral' | 'success' | 'warning' | 'danger' | 'accent'

export type PanelAction = { key: string; label: string; scope: 'row' | 'panel'; danger?: boolean }

export type PanelAuditEntry = {
  at: number
  panel: string
  action: string
  row: string
  error: string | null
}

export type PanelSummary = {
  name: string
  label: string
  pollSeconds: number
  cost?: string
  actions?: PanelAction[]
  error?: string
}

export type PanelRows = {
  columns: string[]
  rows: { key: string; cells: string[]; tone?: PanelTone }[]
  truncated: boolean
}

export type PanelSection = {
  title?: string
  counters: { label: string; value: number }[]
  fields: { label: string; value: string }[]
  table?: PanelRows
}

export type PanelList = { hub: boolean; panels: PanelSummary[]; problems: string[] }

export type PanelFailure = { verb: string; reason: string; stderr: string; stdout: string }

export type PanelContent = {
  rows: PanelRows | null
  data: { sections: PanelSection[]; truncated: boolean } | null
  error?: string
  failures?: PanelFailure[]
  fetch?: { running: boolean; at?: number; error?: string }
}

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    panels: { input: null; output: PanelList }
    'panel-content': { input: { name: string }; output: PanelContent }
    'panel-fetch': { input: { name: string }; output: { started: boolean } }
    'panel-audit': { input: null; output: PanelAuditEntry[] }
    'panel-run': {
      input: { name: string; action: string; row: string }
      output: { output: string; error: string | null }
    }
  }
}
