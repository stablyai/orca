// Only the id rule: record schemas read it, so the journal workers load this file and not the copies' settings.
import type { TuiAgent } from './tui-agent'
import { isTuiAgent } from './tui-agent-config'

const COPY_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/

/** The built-in agent a copy id names, or null for anything that is not a well-formed copy id. */
export function agentCopyBase(id: string): TuiAgent | null {
  const dot = id.indexOf('.')
  if (dot <= 0) {
    return null
  }
  const base = id.slice(0, dot)
  return isTuiAgent(base) && COPY_SLUG.test(id.slice(dot + 1)) ? base : null
}

export function isAgentCopyId(value: unknown): value is string {
  return typeof value === 'string' && agentCopyBase(value) !== null
}

/** A chat keeps its original copy across switches, but only uses it with its own agent. */
export function agentCopyForAgent(id: string | undefined, agent: string): string | undefined {
  return id && agentCopyBase(id) === agent ? id : undefined
}

/** Whether `selector` names `base` itself or one of its copies. */
export function selectsAgent(selector: string | undefined, base: string): boolean {
  return selector !== undefined && (agentCopyBase(selector) ?? selector) === base
}
