import { readFile } from 'node:fs/promises'
import { ConcurrentFileEditError } from '../../../filesystem/concurrent-file-edit-guard'
import {
  hookHasManagedCommand,
  type ManagedCommandPredicate
} from '../commands/managed-hook-command-matching'
import type { HookCommandConfig, HookDefinition, HooksConfig } from './hook-config-schema'
import { isPlainObject, parseHooksJsonText } from './hooks-json-read'
import { writeHooksJsonAsync } from './hooks-json-write-async'

export type ReplaceOwnedHookFn = (
  eventName: string,
  existingHook: HookCommandConfig
) => HookCommandConfig | null

/** Replace only invocation fields, keeping user timeout/async/custom metadata intact. */
export function replaceHookInvocation(
  existing: HookCommandConfig,
  target: { command: string; args?: string[]; shell?: unknown }
): HookCommandConfig {
  const { args: _args, shell: _shell, ...rest } = existing
  return {
    ...rest,
    command: target.command,
    ...(target.args !== undefined ? { args: target.args } : {}),
    ...(target.shell !== undefined ? { shell: target.shell } : {})
  }
}

/** Shape-safe in-place rewrite of owned hook invocations within known events only. */
export function replaceOwnedHookEntriesInPlace(
  config: HooksConfig,
  knownEvents: ReadonlySet<string>,
  isManaged: ManagedCommandPredicate,
  replaceHook: ReplaceOwnedHookFn
): { config: HooksConfig; changed: boolean } {
  if (!isPlainObject(config.hooks)) {
    return { config, changed: false }
  }
  let nextHooks: Record<string, HookDefinition[]> | null = null
  for (const [eventName, definitions] of Object.entries(config.hooks)) {
    if (!knownEvents.has(eventName) || !Array.isArray(definitions)) {
      continue
    }
    let eventChanged = false
    const nextDefinitions = definitions.map((definition) => {
      if (!isPlainObject(definition) || !Array.isArray(definition.hooks)) {
        return definition
      }
      let defChanged = false
      const nextHookList = definition.hooks.map((hook) => {
        const replacement = hookHasManagedCommand(hook, isManaged)
          ? replaceHook(eventName, hook)
          : null
        if (!replacement) {
          return hook
        }
        defChanged = true
        return replacement
      })
      if (!defChanged) {
        return definition
      }
      eventChanged = true
      return { ...definition, hooks: nextHookList }
    })
    if (eventChanged) {
      nextHooks ??= { ...config.hooks }
      nextHooks[eventName] = nextDefinitions
    }
  }
  return nextHooks
    ? { config: { ...config, hooks: nextHooks }, changed: true }
    : { config, changed: false }
}

/** Read once, update owned entries in place, and publish with snapshot CAS + live revocation. */
export async function refreshOwnedHookEntriesInFile(options: {
  configPath: string
  knownEvents: ReadonlySet<string>
  isManaged: ManagedCommandPredicate
  replaceHook: ReplaceOwnedHookFn
  transformConfig?: (config: HooksConfig) => { config: HooksConfig; changed: boolean }
  shouldContinue?: () => boolean
}): Promise<void> {
  if (options.shouldContinue?.() === false) {
    return
  }
  const raw = await readFile(options.configPath, 'utf8').catch(() => null)
  if (raw === null || options.shouldContinue?.() === false) {
    return
  }
  const parsed = parseHooksJsonText(raw)
  if (!parsed) {
    return
  }
  const hooksResult = replaceOwnedHookEntriesInPlace(
    parsed,
    options.knownEvents,
    options.isManaged,
    options.replaceHook
  )
  const finalResult = options.transformConfig
    ? options.transformConfig(hooksResult.config)
    : { config: hooksResult.config, changed: false }
  if (!hooksResult.changed && !finalResult.changed) {
    return
  }
  try {
    await writeHooksJsonAsync(options.configPath, finalResult.config, {
      expectedRaw: raw,
      shouldContinue: options.shouldContinue
    })
  } catch (error) {
    // A concurrent save won; skip this pass and let the next startup refresh retry.
    if (!(error instanceof ConcurrentFileEditError)) {
      throw error
    }
  }
}
