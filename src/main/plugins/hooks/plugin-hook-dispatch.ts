import type { z } from 'zod'
import {
  PLUGIN_HOOK_DENIED_CODE,
  type PluginHookName
} from '../../../shared/plugins/contributions/plugin-hook-contribution'
import type { PluginHookChainOutcome } from '../../../shared/plugins/workers/plugin-hook-chain'
import { toWireWorkspaces } from '../../bots/team-share/teammate-wire-workspace-values'

/**
 * Where Orca's own code meets plugin hooks. Hooks run in the plugin workers of the Orca process
 * handling the request, before it acts: an SSH or WSL terminal or workspace is decided on the
 * desktop before the work is sent to its host; a paired client's request is decided by the server
 * it reaches.
 */
export type PluginHookRunner = {
  /** Synchronous so the common case (no plugin lists the hook) adds no await. */
  wants(event: PluginHookName): boolean
  run(
    event: PluginHookName,
    payload: unknown,
    options?: { observeOnly?: boolean }
  ): Promise<PluginHookChainOutcome>
  /** The first plugin listing `event` with `onError: "deny"`, if any. */
  failsClosedOn?(event: PluginHookName): string | null
}

let runner: PluginHookRunner | null = null

export function setPluginHookRunner(next: PluginHookRunner | null): void {
  runner = next
}

export function pluginHookWanted(event: PluginHookName): boolean {
  return runner?.wants(event) === true
}

/** Who refuses `event` when the caller stops waiting before plugins decide. */
export function pluginHookFailingClosed(event: PluginHookName): string | null {
  return runner?.failsClosedOn?.(event) ?? null
}

/** A plugin hook refused the action; the message names the plugin and its reason. */
export class PluginHookDeniedError extends Error {
  /** Passed through RPC as code `denied_by_plugin`, so callers do not retry it. */
  readonly code = PLUGIN_HOOK_DENIED_CODE
  readonly data: { event: PluginHookName; pluginKey: string; reason: string }

  constructor(
    readonly event: PluginHookName,
    readonly pluginKey: string,
    readonly reason: string
  ) {
    super(`${event} denied by plugin ${pluginKey}: ${reason}`)
    this.name = 'PluginHookDeniedError'
    this.data = { event, pluginKey, reason }
  }
}

/** The payload Orca should act on; throws {@link PluginHookDeniedError} when a plugin refuses. */
export async function runPluginHook<S extends z.ZodType>(
  event: PluginHookName,
  schema: S,
  payload: z.output<S>
): Promise<z.output<S>> {
  if (!runner?.wants(event)) {
    return payload
  }
  const outcome = await runner.run(event, toWireWorkspaces(payload))
  if (outcome.kind === 'deny') {
    throw new PluginHookDeniedError(event, outcome.pluginKey, outcome.reason)
  }
  // Why reparse: the chain validated each change, but the call site needs its own type back.
  const parsed = schema.safeParse(outcome.payload)
  return parsed.success ? parsed.data : payload
}

/** Observe-only hooks: Orca never waits on them, and every listing plugin sees the event. */
export function notifyPluginHook(event: PluginHookName, payload: unknown): void {
  if (runner?.wants(event)) {
    void runner.run(event, toWireWorkspaces(payload), { observeOnly: true }).catch(() => undefined)
  }
}
