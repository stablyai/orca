import { quoteStartupArg, type AgentStartupShell } from './tui-agent-startup-shell'

/**
 * Compose the launch command for a TUI agent's production worker adapter process: `node "<adapter>"`.
 *
 * PURE (renderer-safe): no node imports, no environment reads. The adapter MODULE PATH is resolved
 * by the caller — on the Node side (doubao-worker-adapter-module.ts), which owns filesystem
 * resolution, the `ORCA_WORKER_ADAPTER_PATH` override validation, and packaged-layout candidates.
 * The renderer import graph never touches the filesystem; without a caller-supplied path this
 * returns null and callers fail closed instead of launching a raw CLI that would silently ignore
 * the carrier env.
 *
 * Returns null when no path was supplied — callers fail closed.
 */
export function resolveWorkerAdapterLaunch(
  shell: AgentStartupShell,
  adapterModulePath: string | null | undefined
): string | null {
  if (adapterModulePath === null || adapterModulePath === undefined || adapterModulePath === '') {
    return null
  }
  return `node ${quoteStartupArg(adapterModulePath, shell)}`
}
