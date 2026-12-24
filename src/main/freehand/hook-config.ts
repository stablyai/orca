import type {
  AgentHookInstallState,
  AgentHookInstallStatus
} from '../../shared/agent-hook-listener/configuration/agent-hook-types'
// Preserve user hooks in every shape Freehand accepts (string, {command, timeout_s}, or array).
import { isPlainObject } from '../agent-hooks/installation/configuration/hooks-json-read'
import type { FreehandHookEvent } from './hook-settings'

export type FreehandHookEntry = string | { command: string; timeout_s?: number }

function readEntryCommand(entry: unknown): string | null {
  if (typeof entry === 'string') {
    const trimmed = entry.trim()
    return trimmed.length > 0 ? trimmed : null
  }
  if (isPlainObject(entry) && typeof entry.command === 'string') {
    const trimmed = entry.command.trim()
    return trimmed.length > 0 ? trimmed : null
  }
  return null
}

function normalizeEventEntries(raw: unknown): unknown[] {
  if (raw === undefined || raw === null) {
    return []
  }
  if (Array.isArray(raw)) {
    return [...raw]
  }
  return [raw]
}

export function inspectFreehandHooks(
  config: Record<string, unknown>,
  events: readonly FreehandHookEvent[],
  managedCommand: string,
  isManaged: (command: string) => boolean
): {
  managedCount: number
  missing: FreehandHookEvent[]
  outdated: FreehandHookEvent[]
  hasManagedEntries: boolean
} {
  const hooks = isPlainObject(config.hooks) ? config.hooks : {}
  let managedCount = 0
  const missing: FreehandHookEvent[] = []
  const outdated: FreehandHookEvent[] = []

  for (const event of events) {
    const commands = normalizeEventEntries(hooks[event])
      .map(readEntryCommand)
      .filter((command): command is string => command !== null)
    const managedMatches = commands.filter(isManaged)
    if (managedMatches.length === 1 && managedMatches[0] === managedCommand) {
      managedCount += 1
    } else if (managedMatches.length > 0) {
      outdated.push(event)
    } else {
      missing.push(event)
    }
  }

  return {
    managedCount,
    missing,
    outdated,
    hasManagedEntries: managedCount > 0 || outdated.length > 0
  }
}

export function applyFreehandManagedHooks(
  config: Record<string, unknown>,
  events: readonly FreehandHookEvent[],
  managedCommand: string,
  isManaged: (command: string) => boolean
): { config: Record<string, unknown>; changed: boolean } {
  const existingHooks = isPlainObject(config.hooks) ? config.hooks : {}
  const nextHooks: Record<string, unknown> = { ...existingHooks }
  let changed = !isPlainObject(config.hooks)

  for (const event of events) {
    const existing = normalizeEventEntries(existingHooks[event])
    const preserved = existing.filter((entry) => {
      const command = readEntryCommand(entry)
      return command === null || !isManaged(command)
    })
    const nextList = [...preserved, managedCommand]
    const currentIsAlreadyExact =
      Array.isArray(existingHooks[event]) &&
      existingHooks[event].length === nextList.length &&
      existingHooks[event].every((item, index) => item === nextList[index])
    if (!currentIsAlreadyExact) {
      nextHooks[event] = nextList
      changed = true
    }
  }

  if (!changed) {
    return { config, changed: false }
  }
  return {
    config: { ...config, hooks: nextHooks },
    changed: true
  }
}

export function removeFreehandManagedHooks(
  config: Record<string, unknown>,
  isManaged: (command: string) => boolean
): { config: Record<string, unknown>; changed: boolean } {
  if (!isPlainObject(config.hooks)) {
    return { config, changed: false }
  }
  const nextHooks: Record<string, unknown> = {}
  let changed = false

  for (const [event, raw] of Object.entries(config.hooks)) {
    if (Array.isArray(raw)) {
      const preserved = raw.filter((entry) => {
        const command = readEntryCommand(entry)
        return command === null || !isManaged(command)
      })
      if (preserved.length !== raw.length) {
        changed = true
      }
      if (preserved.length > 0) {
        nextHooks[event] = preserved
      } else if (raw.length > 0) {
        changed = true
      }
      continue
    }
    const command = readEntryCommand(raw)
    if (command !== null && isManaged(command)) {
      changed = true
      continue
    }
    nextHooks[event] = raw
  }

  if (!changed) {
    return { config, changed: false }
  }
  const nextConfig: Record<string, unknown> = { ...config }
  if (Object.keys(nextHooks).length > 0) {
    nextConfig.hooks = nextHooks
  } else {
    delete nextConfig.hooks
  }
  return { config: nextConfig, changed: true }
}

export type FreehandConfigObjectRead = {
  config: Record<string, unknown> | null
  unparsable: boolean
  raw: string | null | undefined
}

export function parseFreehandConfigObject(raw: string | null): FreehandConfigObjectRead {
  if (raw === null) {
    return { config: {}, unparsable: false, raw: null }
  }
  const content = (raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw).trim()
  if (!content) {
    return { config: {}, unparsable: false, raw }
  }
  try {
    const parsed: unknown = JSON.parse(content)
    return { config: isPlainObject(parsed) ? parsed : null, unparsable: false, raw }
  } catch {
    return { config: null, unparsable: true, raw }
  }
}

export function buildFreehandHookStatus(
  configPath: string,
  inspection: ReturnType<typeof inspectFreehandHooks>,
  eventCount: number,
  scriptPresent: boolean
): AgentHookInstallStatus {
  const managedHooksPresent = inspection.hasManagedEntries || scriptPresent
  let state: AgentHookInstallState
  let detail: string | null
  if (inspection.managedCount === eventCount && scriptPresent) {
    state = 'installed'
    detail = null
  } else if (!inspection.hasManagedEntries && inspection.missing.length === eventCount) {
    state = 'not_installed'
    detail = null
  } else {
    state = 'partial'
    const parts: string[] = []
    if (inspection.hasManagedEntries && !scriptPresent) {
      parts.push('Managed hook script missing')
    }
    if (inspection.outdated.length > 0) {
      parts.push(`Managed hook command outdated for events: ${inspection.outdated.join(', ')}`)
    }
    if (inspection.missing.length > 0) {
      parts.push(`Managed hook missing for events: ${inspection.missing.join(', ')}`)
    }
    detail = parts.join('; ')
  }
  return {
    agent: 'freehand',
    state,
    configPath,
    managedHooksPresent,
    hasManagedEntries: inspection.hasManagedEntries,
    detail
  }
}
