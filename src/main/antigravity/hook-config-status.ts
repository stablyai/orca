import type {
  AgentHookInstallState,
  AgentHookInstallStatus
} from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { HooksJsonSnapshot } from '../agent-hooks/installation/configuration/hooks-json-read'
import type { HookDefinition } from '../agent-hooks/installation/configuration/hook-config-schema'
import { ANTIGRAVITY_EVENTS } from './hook-events'
import { getAntigravityManagedCommand, getAntigravityManagedScriptPath } from './hook-command'
import {
  bundleHasStaleManagedCommand,
  createAntigravityManagedCommandMatcher,
  getBundle,
  hasManagedCommand,
  indexRawAntigravityBundleFields
} from './hooks-json-bundle'

export function hookConfigStatus(
  configPath: string,
  { config, raw }: HooksJsonSnapshot
): AgentHookInstallStatus {
  const scriptPath = getAntigravityManagedScriptPath()
  if (!config) {
    return {
      agent: 'antigravity',
      state: 'error',
      configPath,
      managedHooksPresent: false,
      detail: 'Could not parse Antigravity hooks.json'
    }
  }

  const bundle = getBundle(config)
  const isManagedCommand = createAntigravityManagedCommandMatcher()
  const currentCommands = new Set(
    ANTIGRAVITY_EVENTS.map((event) => getAntigravityManagedCommand(scriptPath, event))
  )
  const rawIndex = indexRawAntigravityBundleFields(raw)
  const staleManagedPresent = bundleHasStaleManagedCommand(
    bundle,
    isManagedCommand,
    currentCommands,
    raw
  )
  const missing: string[] = []
  let presentCount = 0
  for (const event of ANTIGRAVITY_EVENTS) {
    const definitions = Array.isArray(bundle[event.eventName])
      ? (bundle[event.eventName] as HookDefinition[])
      : []
    const cmd = getAntigravityManagedCommand(scriptPath, event)
    if (hasManagedCommand(definitions, cmd, rawIndex?.get(event.eventName))) {
      presentCount += 1
    } else {
      missing.push(event.eventName)
    }
  }

  const managedHooksPresent = presentCount > 0 || staleManagedPresent
  let state: AgentHookInstallState
  let detail: string | null
  if (missing.length === 0 && !staleManagedPresent) {
    state = 'installed'
    detail = null
  } else if (presentCount === 0 && !staleManagedPresent) {
    state = 'not_installed'
    detail = null
  } else {
    state = 'partial'
    detail =
      missing.length > 0
        ? `Managed hook missing for events: ${missing.join(', ')}`
        : 'Stale managed hook entries need cleanup'
  }
  return { agent: 'antigravity', state, configPath, managedHooksPresent, detail }
}
