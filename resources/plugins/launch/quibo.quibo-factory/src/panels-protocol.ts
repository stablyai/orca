export type PanelTone = 'neutral' | 'success' | 'warning' | 'danger' | 'accent'

export type PanelSummary = {
  name: string
  label: string
  pollSeconds: number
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

export type PanelContent = {
  rows: PanelRows | null
  data: { sections: PanelSection[]; truncated: boolean } | null
  error?: string
}

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    panels: { input: null; output: PanelList }
    'panel-content': { input: { name: string }; output: PanelContent }
  }
}
