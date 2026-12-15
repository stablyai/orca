/** Topo-managed MCP servers for a workspace, as a Claude plugin plus its secret env. */
export type TopoMcpLaunch = { pluginDir: string; env: Record<string, string> }

export type ResolveTopoMcp = (workspaceId: string) => Promise<TopoMcpLaunch | null>

type LocalPlugin = { type: 'local'; path: string }

/** Adds the Topo MCP plugin after the discovered ones; leaves options untouched without it. */
export function withTopoMcpPlugin<P>(
  plugins: readonly P[] | undefined,
  topoMcp: TopoMcpLaunch | null
): { plugins?: (P | LocalPlugin)[] } {
  return topoMcp
    ? { plugins: [...(plugins ?? []), { type: 'local', path: topoMcp.pluginDir }] }
    : {}
}
