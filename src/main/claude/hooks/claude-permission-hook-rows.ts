import { isPlainRecord } from '#shared/validation/plain-record'
import {
  createManagedCommandMatcher,
  hookHasManagedCommand,
  removeManagedCommands
} from '../../agent-hooks/installation/commands/managed-hook-command-matching'
import type {
  HookCommandConfig,
  HookDefinition,
  HooksConfig
} from '../../agent-hooks/installation/configuration/hook-config-schema'
import type { ClaudeManagedHookPlan } from './claude-managed-hook-events'
import { applyManagedHooks, getManagedScriptFileName } from './hook-settings'

const EVENT = 'PermissionRequest'

function hasOrcaHook(rows: HookDefinition[] | undefined): boolean {
  if (!Array.isArray(rows)) {
    return false
  }
  const kept = removeManagedCommands(rows, createManagedCommandMatcher(getManagedScriptFileName()))
  return kept.length !== rows.length || kept.some((row, index) => row !== rows[index])
}

/** Orca's hooks alone: whatever else a rows file gained must never reach Claude's settings. */
export function orcaPermissionRows(rows: unknown): HookDefinition[] {
  const isOrcas = createManagedCommandMatcher(getManagedScriptFileName())
  return (Array.isArray(rows) ? rows : []).flatMap((row: unknown) => {
    const hooks: HookCommandConfig[] =
      isPlainRecord(row) && Array.isArray(row.hooks) ? row.hooks : []
    const owned = hooks.filter((hook) => hookHasManagedCommand(hook, isOrcas))
    return owned.length > 0 ? [{ matcher: '*', hooks: owned }] : []
  })
}

/** Whether someone else's entry already makes Claude ignore the skip variable: any one does, for any tool. */
export function hasForeignPermissionHook({ hooks }: HooksConfig): boolean {
  const rows = isPlainRecord(hooks) ? hooks[EVENT] : undefined
  return (
    Array.isArray(rows) &&
    removeManagedCommands(rows, createManagedCommandMatcher(getManagedScriptFileName())).length > 0
  )
}

/** Which of Orca's hooks a Claude settings file holds: `moved` once only the approval hook is missing. */
export function claudeHooksHeldBy({ hooks }: HooksConfig): 'none' | 'moved' | 'all' {
  if (!isPlainRecord(hooks) || !Object.values(hooks).some(hasOrcaHook)) {
    return 'none'
  }
  return hasOrcaHook(hooks[EVENT]) ? 'all' : 'moved'
}

/** Settings with the approval row they gave up back, so moving the hook keeps the `async` a user gave it. */
export function withMovedPermissionHook(
  config: HooksConfig,
  movedRows: HookDefinition[],
  plan: ClaudeManagedHookPlan
): HooksConfig {
  const owned = [...plan.install, ...plan.retire].some((event) => event.eventName === EVENT)
  const rows = config.hooks?.[EVENT]
  if (!owned || movedRows.length === 0 || hasOrcaHook(rows)) {
    return config
  }
  return {
    ...config,
    hooks: { ...config.hooks, [EVENT]: [...(Array.isArray(rows) ? rows : []), ...movedRows] }
  }
}

/** Orca's approval row alone, exactly as an install would write it over `config`. */
export function claudePermissionHookRow(
  config: HooksConfig,
  hookForEvent: (eventName: string) => HookCommandConfig
): HookDefinition[] {
  const installed = applyManagedHooks(
    config,
    hookForEvent,
    getManagedScriptFileName(),
    {
      install: [{ eventName: EVENT, definition: { matcher: '*' } }],
      retire: [],
      statusLine: 'leave'
    },
    process.platform !== 'win32'
  )
  return installed.hooks?.[EVENT]?.slice(-1) ?? []
}
