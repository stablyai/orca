/** The kinds of plugin a list can be narrowed to, in the order it offers them. */
export const PLUGIN_FILTER_KINDS = [
  'themes',
  'languages',
  'translations',
  'icons',
  'editors',
  'commands',
  'machines',
  'games'
] as const
export type PluginFilterKind = (typeof PLUGIN_FILTER_KINDS)[number]

export function isPluginFilterKind(value: string): value is PluginFilterKind {
  return PLUGIN_FILTER_KINDS.some((kind) => kind === value)
}
