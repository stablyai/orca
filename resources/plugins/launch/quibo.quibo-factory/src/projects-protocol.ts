export type Projects = {
  projects: { id: string; name: string }[]
  /** Empty when the plugin's own database settings are in use. */
  active: string
  error: string | null
}

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    projects: { input: null; output: Projects }
    switchProject: { input: { id: string }; output: { error: string | null } }
  }
}
