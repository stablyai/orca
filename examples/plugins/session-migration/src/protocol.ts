export interface Entry {
  key: string
  group: string
  path: string
  workspaceId: string
  agent: string
  id: string
  title: string
}
export interface Catalog {
  entries: Entry[]
  targets: { id: string; name: string }[]
  notes: string[]
}
declare module 'orca' {
  interface PluginRequests {
    scan: { output: Catalog }
    saved: { output: Entry[] }
    add: { input: { key: string; target: string }; output: Entry }
    resume: { input: { key: string }; output: boolean }
  }
}
