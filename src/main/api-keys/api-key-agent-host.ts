/**
 * Where the runtime finds the live API key wiring. Only the Electron app installs it, since the key
 * vault is sealed through Electron; Node hosts (orcad, the CLI) leave it empty and refuse key calls.
 * A loader keeps Electron out of everything the CLI, the runtime server and the chat lanes bundle.
 */
import type { ApiKeyAgentDeps } from './api-key-agent'

export type ApiKeyAgentDepsLoader = () => Promise<ApiKeyAgentDeps>

let loader: ApiKeyAgentDepsLoader | null = null

export function setApiKeyAgentDepsLoader(next: ApiKeyAgentDepsLoader | null): void {
  loader = next
}

export const API_KEYS_UNAVAILABLE_DETAIL =
  'API keys live in the Orca desktop app. This Orca host has no API keys.'

/** The live wiring, or null on a host without a key vault. */
export async function loadApiKeyAgentDeps(): Promise<ApiKeyAgentDeps | null> {
  return loader ? loader() : null
}
