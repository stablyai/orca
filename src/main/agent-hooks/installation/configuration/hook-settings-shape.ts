import { parseTree } from 'jsonc-parser'
import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '#shared/agent-hook-listener/configuration/agent-hook-types'
import { editJsoncPath, findActiveJsonNode } from '#shared/json/jsonc-edit'
import { withoutByteOrderMark } from '#shared/text/byte-order-mark'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { HookDefinition, HooksConfig } from './hook-config-schema'
import { hooksJsonErrorStatus } from './hooks-json-read'

/** The user's settings hold a value Orca cannot add hooks to without losing it. */
export class HookSettingsShapeError extends Error {
  constructor(path: string, expected: 'an object' | 'a list' | 'true or false') {
    super(`"${path}" must be ${expected}. Fix or remove it, then try again.`)
  }
}

export const isEmptyValue = (value: unknown): boolean =>
  value === undefined || value === null || value === ''

/** The `hooks` map to add to; a value with content that is no map is refused, not replaced. */
export function hooksObject(hooks: unknown): NonNullable<HooksConfig['hooks']> {
  if (isPlainRecord(hooks)) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hookEventList checks each list Orca adds to.
    return hooks as NonNullable<HooksConfig['hooks']>
  }
  if (isEmptyValue(hooks) || (Array.isArray(hooks) && hooks.length === 0)) {
    return {}
  }
  throw new HookSettingsShapeError('hooks', 'an object')
}

/** The entries to keep beside Orca's; a value with content that is no list is refused, not replaced. */
export function hookEventList(
  hooks: Record<string, unknown>,
  eventName: string,
  path = 'hooks'
): HookDefinition[] {
  const entries = hooks[eventName]
  if (Array.isArray(entries)) {
    return entries
  }
  if (isEmptyValue(entries)) {
    return []
  }
  throw new HookSettingsShapeError(`${path}.${eventName}`, 'a list')
}

/** The status for a refused local install; any other error is thrown again. */
export function refusedHookInstall(
  agent: AgentHookTarget,
  configPath: string,
  error: unknown
): AgentHookInstallStatus {
  if (!(error instanceof HookSettingsShapeError)) {
    throw error
  }
  console.warn(`[agent-hooks] ${agent} hooks not added to ${configPath}: ${error.message}`)
  return hooksJsonErrorStatus(agent, configPath, error.message, true)
}

/** Hooks need an object at `path`: an empty value is replaced, anything else is the user's to fix. */
export function withHooksObjectAt(text: string, path: readonly string[]): string {
  const json = withoutByteOrderMark(text)
  const node = findActiveJsonNode(parseTree(json, [], { allowTrailingComma: true }), path)
  if (!node || node.type === 'object') {
    return text
  }
  // Compared as text, so a commented-out hook inside the brackets counts as content.
  if (/^(null|""|\[\s*\])$/.test(json.slice(node.offset, node.offset + node.length))) {
    return editJsoncPath(text, path, {})
  }
  throw new HookSettingsShapeError(path.join('.'), 'an object')
}
