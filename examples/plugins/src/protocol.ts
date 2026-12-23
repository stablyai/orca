export interface Entry {
  key: string
  group: string
  path: string
  workspaceId: string
  agent: string
  id: string
  title: string
  exportFile?: string
}
export interface Catalog {
  entries: Entry[]
  targets: { id: string; name: string }[]
  notes: string[]
  chatgptExport?: string
}
declare module 'orca' {
  interface PluginRequests {
    scan: { output: Catalog }
    saved: { output: Entry[] }
    setChatgptExport: { input: { path: string }; output: number }
    previewChatgpt: { input: { key: string }; output: string }
    add: { input: { key: string; target: string }; output: Entry }
    resume: { input: { key: string }; output: boolean }
  }
}
