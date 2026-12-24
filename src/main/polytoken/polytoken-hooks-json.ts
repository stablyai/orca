import { isDeepStrictEqual } from 'node:util'
import { isPlainRecord } from '../../shared/validation/plain-record'
import { createManagedCommandMatcher } from '../agent-hooks/installation/commands/managed-hook-command-matching'
import { wrapPosixHookCommand } from '../agent-hooks/installation/commands/posix-hook-command'

export const SCRIPT_NAME = 'polytoken-hook.sh'
const ownsCommand = createManagedCommandMatcher(SCRIPT_NAME)

// post_model_turn can arrive after stop and wrongly reopen a finished turn.
const events = [
  'session_start',
  'pre_user_prompt',
  'pre_model_turn',
  'pre_tool_use',
  'post_tool_use',
  'post_tool_use_failure',
  'stop'
]
const managedName = (event: string): string => `orca-managed-polytoken-${event}`

function readEntries(raw: string | null): Record<string, unknown>[] {
  if (raw === null) {
    return []
  }
  const value: unknown = JSON.parse(raw)
  if (!Array.isArray(value) || !value.every(isPlainRecord)) {
    throw new Error('Expected an array of hook objects in Polytoken hooks.json')
  }
  return value
}

export function hasCurrentPolytokenHooks(raw: string, scriptPath: string): boolean {
  const entries = readEntries(raw)
  const bash = wrapPosixHookCommand(scriptPath)
  return events.every((event) => {
    const name = managedName(event)
    const matches = entries.filter((entry) => entry.name === name)
    return matches.length === 1 && isDeepStrictEqual(matches[0], { name, event, handler: { bash } })
  })
}

export function updatePolytokenHooks(
  raw: string | null,
  action: 'status' | 'install' | 'remove',
  scriptPath: string
) {
  const entries = readEntries(raw)
  const command = wrapPosixHookCommand(scriptPath)
  const present = new Set<string>()
  const kept = entries.filter(({ name, event, handler }) => {
    if (typeof event !== 'string' || !events.includes(event)) {
      return true
    }
    const bash =
      isPlainRecord(handler) && typeof handler.bash === 'string' ? handler.bash : undefined
    if (name !== managedName(event) && name !== `orca-managed-${event}`) {
      return true
    }
    if (bash !== command && !ownsCommand(bash)) {
      if (name === managedName(event) && action === 'install') {
        throw new Error(`Polytoken hook name already in use: ${name}`)
      }
      return true
    }
    present.add(event)
    return false
  })
  const next =
    action === 'install'
      ? [
          ...kept,
          ...events.map((event) => ({
            name: managedName(event),
            event,
            handler: { bash: command }
          }))
        ]
      : kept
  const count = action === 'status' ? present.size : next.length - kept.length
  const state =
    count === events.length
      ? ('installed' as const)
      : count
        ? ('partial' as const)
        : ('not_installed' as const)
  return {
    state,
    managedHooksPresent: count > 0,
    text:
      action === 'status' || (action === 'remove' && !present.size)
        ? (raw ?? '')
        : `${JSON.stringify(next, null, 2)}\n`
  }
}
