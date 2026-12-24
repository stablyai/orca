// Leave 16 KiB of the panel's 64 KiB message for both paths and the request envelope.
export const inlineEditLimit = 48 * 1024
export const inlineSizeWarning =
  'Inline editing supports up to 48 KiB. Add the source folder to Orca to edit larger files.'

export const launches = [
  'Claude Code',
  'Codex CLI',
  'Codex in Orca',
  'Gemini CLI',
  'Grok Build',
  'Hermes'
] as const
export type Launch = (typeof launches)[number]
export type Source = {
  entry: string
  target: string
  name: string
  kind: 'Instructions' | 'Skills'
  scope: 'User' | 'Project' | 'OtherWorkspace'
  reason: string
  launches: Launch[]
}
export type Location = { workspaceKey: string }
export type Selection = Location & { entry: string; target: string }
export type Catalog = { sources: Source[] }
export type Preview = { text: string; digest: string }
export type SaveRequest = Selection & Preview & { saveId: string }
export type Saved = Preview & { recoveryPath: string }
export type SaveResult = Pick<Saved, 'digest' | 'recoveryPath'> | { error: string }
export type OpenResult = { kind: 'tab' } | ({ kind: 'inline'; readOnlyReason?: string } & Preview)
declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- plugin event declaration merging
  interface PluginPanelEvents {
    'context.saveFinished': Location & {
      target: string
      saveId: string
      result: SaveResult
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-definitions -- plugin request declaration merging
  interface PluginRequests {
    'context.current': { input: Record<string, never>; output: string | null }
    'context.scan': { input: Location; output: Catalog }
    'context.open': { input: Selection & { hasDraft?: boolean }; output: OpenResult }
    'context.saveResult': { input: { saveId: string }; output: SaveResult | null }
    'context.save': {
      input: SaveRequest
      output: Saved
    }
  }
}
