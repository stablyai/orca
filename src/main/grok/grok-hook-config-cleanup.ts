import {
  createManagedCommandMatcher,
  stripManagedHookEntries
} from '../agent-hooks/installation/commands/managed-hook-command-matching'
import type { HooksConfig } from '../agent-hooks/installation/configuration/hook-config-schema'

export type GrokHookConfigCleanup = {
  config: HooksConfig
  removedAny: boolean
}

export function removeManagedGrokHookEntries(
  config: HooksConfig,
  scriptFileName: string
): GrokHookConfigCleanup {
  const nextConfig = { ...config }
  const nextHooks = { ...config.hooks }
  const isManagedCommand = createManagedCommandMatcher(scriptFileName)

  if (!stripManagedHookEntries(nextHooks, isManagedCommand)) {
    return { config, removedAny: false }
  }
  if (Object.keys(nextHooks).length === 0) {
    delete nextConfig.hooks
  } else {
    nextConfig.hooks = nextHooks
  }
  return { config: nextConfig, removedAny: true }
}

// Remove Orca-owned hookless remnants even with schema keys, or they look like a deliberate user opt-out.
export function isOrcaOwnedRemnant(config: HooksConfig): boolean {
  return Object.keys(config.hooks ?? {}).length === 0
}
