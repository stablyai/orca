import type { z } from 'zod'
import type { PluginHostMethodSpec } from '../../../../shared/plugins/workers/plugin-host-api'
import type { PluginHostCallScope } from './plugin-host-call-scope'
import type { PluginSurface } from '../../../../shared/plugins/frames/plugin-protocol'
import type { PluginHostServices } from './plugin-host-method-bindings'

export type PluginHostMethodContext = {
  pluginId: string
  /** Who called: frames (panel, editor) see less than a full-access worker. */
  surface: PluginSurface
  services: PluginHostServices
  scope: PluginHostCallScope
}

export type PreparedPluginHostCall =
  | { ok: false; issue: string }
  | {
      ok: true
      params: unknown
      /** Runs the handler; `value` is null when the result failed its schema. */
      execute: (ctx: PluginHostMethodContext) => Promise<{ value: unknown } | null>
    }

type PluginValidationIssue = {
  path?: readonly PropertyKey[]
  message?: string
  code?: string
  errors?: readonly (readonly PluginValidationIssue[])[]
}

/** Returns the deepest actionable issue, including paths hidden in invalid_union branches. */
export function firstPluginValidationIssue(
  issue: PluginValidationIssue | undefined
): PluginValidationIssue | undefined {
  if (issue?.code === 'invalid_union' && issue.errors) {
    for (const branch of issue.errors) {
      const nested = firstPluginValidationIssue(branch[0])
      if (nested) {
        return { ...nested, path: [...(issue.path ?? []), ...(nested.path ?? [])] }
      }
    }
  }
  return issue
}

export function formatPluginValidationPath(path: readonly PropertyKey[] | undefined): string {
  return (
    path?.reduce<string>(
      (result, segment) =>
        typeof segment === 'number' ? `${result}[${segment}]` : `${result}.${String(segment)}`,
      'input'
    ) ?? 'input'
  )
}

export type BoundPluginHostMethod = {
  spec: PluginHostMethodSpec
  prepare: (params: unknown) => PreparedPluginHostCall
}

export function bind<P extends z.ZodType, R extends z.ZodType>(
  spec: PluginHostMethodSpec<P, R>,
  handler: (params: z.output<P>, ctx: PluginHostMethodContext) => Promise<z.input<R>>
): BoundPluginHostMethod {
  return {
    spec,
    prepare(raw) {
      const parsed = spec.params.safeParse(raw)
      if (!parsed.success) {
        const issue = firstPluginValidationIssue(parsed.error.issues[0])
        const path = formatPluginValidationPath(issue?.path)
        return { ok: false, issue: `${path}: ${issue?.message ?? 'invalid params'}` }
      }
      return {
        ok: true,
        params: parsed.data,
        async execute(ctx) {
          const result = spec.result.safeParse(await handler(parsed.data, ctx))
          return result.success ? { value: result.data } : null
        }
      }
    }
  }
}
