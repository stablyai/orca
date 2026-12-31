import {
  buildManagedCommandHook,
  MANAGED_HOOK_TIMEOUT_SECONDS,
  type HookDefinition,
  type HooksConfig
} from '../../agent-hooks/installation/configuration/hook-config-schema'
import {
  createManagedCommandMatcher,
  type ManagedCommandPredicate
} from '../../agent-hooks/installation/commands/managed-hook-command-matching'
import {
  ANTIGRAVITY_EVENTS,
  ANTIGRAVITY_HOOK_BUNDLE_NAME,
  ANTIGRAVITY_MANAGED_SCRIPT_FILE_NAMES,
  type AntigravityEvent
} from './hook-events'
import {
  activeEntryField,
  activeHooksArray,
  hasNoCustomArgs,
  indexRawAntigravityBundleFields,
  isManagedCommandEntry,
  preserveRecordKeyOrder,
  type RawBundleFieldIndex,
  type RawEntryActiveFields
} from './hook-raw-json-fields'
import { resolveManagedHookTimeout } from './hook-timeout-policy'
import { isPlainRecord } from '#shared/validation/plain-record'

export { indexRawAntigravityBundleFields } from './hook-raw-json-fields'
export { bundleHasStaleManagedCommand, hasManagedCommand } from './hooks-json-status'
export {
  getAntigravityDefaultTimeoutSeconds,
  resolveAntigravityManagedTimeoutSeconds
} from './hook-timeout-policy'

function setOwnDataProperty(target: Record<string, unknown>, key: string, value: unknown): void {
  // User-editable hooks.json may contain `"__proto__"`; define it as an inert own data property.
  if (key === '__proto__') {
    Object.defineProperty(target, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true
    })
  } else {
    target[key] = value
  }
}

export function getBundle(config: HooksConfig): Record<string, unknown> {
  const existing = config[ANTIGRAVITY_HOOK_BUNDLE_NAME]
  return isPlainRecord(existing) ? { ...existing } : {}
}

export function createAntigravityManagedCommandMatcher(): (command: string | undefined) => boolean {
  const matchers = ANTIGRAVITY_MANAGED_SCRIPT_FILE_NAMES.map((scriptFileName) =>
    createManagedCommandMatcher(scriptFileName)
  )
  return (command) => matchers.some((matcher) => matcher(command))
}

function cleanEventDefinitions(
  definitions: readonly unknown[],
  rawEvent: Map<number, RawEntryActiveFields> | undefined,
  isManagedCommand: ManagedCommandPredicate
): { cleaned: HookDefinition[]; removed: boolean } {
  const cleaned: HookDefinition[] = []
  let removed = false
  for (let defIndex = 0; defIndex < definitions.length; defIndex++) {
    const definition = definitions[defIndex]
    if (!isPlainRecord(definition)) {
      // Preserve non-object entries verbatim.
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hooks.json is user-editable and may contain non-object array entries.
      cleaned.push(definition as HookDefinition)
      continue
    }
    const rawEntry = rawEvent?.get(defIndex)
    const directCommand = activeEntryField(definition, rawEntry?.command, 'command')
    const directArgs = activeEntryField(definition, rawEntry?.args, 'args')
    const directCommandManaged = isManagedCommandEntry(
      definition,
      directCommand,
      directArgs,
      isManagedCommand
    )

    const activeHooks = activeHooksArray(definition, rawEntry)
    let nextHooks: unknown[] | undefined
    let nestedRemoved = false
    if (activeHooks) {
      nextHooks = []
      for (let hookIndex = 0; hookIndex < activeHooks.hooks.length; hookIndex++) {
        const hook = activeHooks.hooks[hookIndex]
        if (!isPlainRecord(hook)) {
          nextHooks.push(hook)
          continue
        }
        const rawHook = rawEntry?.hooks.get(hookIndex)
        const nestedCommand = activeEntryField(hook, rawHook?.command, 'command')
        const nestedArgs = activeEntryField(hook, rawHook?.args, 'args')
        if (isManagedCommandEntry(hook, nestedCommand, nestedArgs, isManagedCommand)) {
          nestedRemoved = true
          continue
        }
        nextHooks.push(
          preserveRecordKeyOrder(hook, {
            command: nestedCommand,
            timeout: rawHook?.timeout,
            args: nestedArgs
          })
        )
      }
    }

    const base = directCommandManaged
      ? Object.fromEntries(
          Object.entries(definition).filter(
            ([key]) => key.toLowerCase() !== 'command' && key.toLowerCase() !== 'args'
          )
        )
      : preserveRecordKeyOrder(definition, {
          command: directCommand,
          timeout: rawEntry?.timeout,
          args: directArgs,
          hooks: rawEntry?.hooksField
        })
    const stripAlt = hasNoCustomArgs(directArgs?.value)
    const dropBash = stripAlt && typeof base.bash === 'string' && isManagedCommand(base.bash)
    const dropPowershell =
      stripAlt && typeof base.powershell === 'string' && isManagedCommand(base.powershell)
    const altRemoved = dropBash || dropPowershell
    const dropHooks = Boolean(activeHooks && nextHooks !== undefined && nestedRemoved)
    const nextDefinition: Record<string, unknown> = {}
    for (const key of Object.keys(base)) {
      if ((dropBash && key === 'bash') || (dropPowershell && key === 'powershell')) {
        continue
      }
      if (dropHooks && key.toLowerCase() === 'hooks') {
        continue
      }
      setOwnDataProperty(nextDefinition, key, base[key])
    }
    if (activeHooks && nextHooks !== undefined && (!nestedRemoved || nextHooks.length > 0)) {
      nextDefinition[activeHooks.key] = nextHooks
    }

    const entryRemoved = directCommandManaged || altRemoved || nestedRemoved
    if (!entryRemoved) {
      cleaned.push(nextDefinition)
      continue
    }
    removed = true
    const remainingHooks = activeHooksArray(nextDefinition)?.hooks
    const hasRemainingCommand =
      typeof activeEntryField(nextDefinition, undefined, 'command')?.value === 'string' ||
      typeof nextDefinition.bash === 'string' ||
      typeof nextDefinition.powershell === 'string' ||
      (Array.isArray(remainingHooks) && remainingHooks.length > 0)
    if (hasRemainingCommand) {
      cleaned.push(nextDefinition)
    }
  }
  return { cleaned, removed }
}

function buildEventDefinition(
  event: AntigravityEvent,
  command: string,
  timeout: number
): HookDefinition {
  return event.schema === 'tool'
    ? { matcher: '*', hooks: [buildManagedCommandHook(command, timeout)] }
    : { type: 'command', command, timeout }
}

function removeManagedCommandsFromBundle(
  bundle: Record<string, unknown>,
  isManagedCommand: ManagedCommandPredicate,
  rawIndex?: RawBundleFieldIndex
): { bundle: Record<string, unknown>; removed: boolean } {
  const next: Record<string, unknown> = {}
  let removed = false
  for (const eventName of Object.keys(bundle)) {
    const definitions = bundle[eventName]
    if (!Array.isArray(definitions)) {
      setOwnDataProperty(next, eventName, definitions)
      continue
    }
    const result = cleanEventDefinitions(definitions, rawIndex?.get(eventName), isManagedCommand)
    removed ||= result.removed
    if (result.cleaned.length > 0) {
      setOwnDataProperty(next, eventName, result.cleaned)
    }
  }
  return { bundle: next, removed }
}

export function buildInstalledConfig(
  config: HooksConfig,
  commandForEvent: (event: AntigravityEvent) => string,
  isManagedCommand: ManagedCommandPredicate,
  defaultTimeoutSeconds = MANAGED_HOOK_TIMEOUT_SECONDS,
  raw?: string | null
): void {
  const existingBundle = getBundle(config)
  const rawIndex = indexRawAntigravityBundleFields(raw)
  const { bundle } = removeManagedCommandsFromBundle(existingBundle, isManagedCommand, rawIndex)

  for (const event of ANTIGRAVITY_EVENTS) {
    const previous = existingBundle[event.eventName]
    const timeout = Array.isArray(previous)
      ? resolveManagedHookTimeout(
          previous,
          rawIndex?.get(event.eventName),
          isManagedCommand,
          defaultTimeoutSeconds
        )
      : defaultTimeoutSeconds
    const current = Array.isArray(bundle[event.eventName])
      ? (bundle[event.eventName] as HookDefinition[])
      : []
    bundle[event.eventName] = [
      ...current,
      buildEventDefinition(event, commandForEvent(event), timeout)
    ]
  }
  config[ANTIGRAVITY_HOOK_BUNDLE_NAME] = bundle
}

export function removeInstalledConfig(
  config: HooksConfig,
  raw?: string | null
): { config: HooksConfig; removed: boolean } {
  const { bundle, removed } = removeManagedCommandsFromBundle(
    getBundle(config),
    createAntigravityManagedCommandMatcher(),
    indexRawAntigravityBundleFields(raw)
  )
  if (!removed) {
    return { config, removed: false }
  }
  const hasRemainingBundle = Object.keys(bundle).length > 0
  const nextConfig: HooksConfig = {}
  const keys = Object.keys(config)
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!
    if (key === ANTIGRAVITY_HOOK_BUNDLE_NAME) {
      if (hasRemainingBundle) {
        setOwnDataProperty(nextConfig, key, bundle)
      }
      continue
    }
    setOwnDataProperty(nextConfig, key, config[key])
  }
  if (hasRemainingBundle && !Object.hasOwn(nextConfig, ANTIGRAVITY_HOOK_BUNDLE_NAME)) {
    setOwnDataProperty(nextConfig, ANTIGRAVITY_HOOK_BUNDLE_NAME, bundle)
  }
  return { config: nextConfig, removed: true }
}
