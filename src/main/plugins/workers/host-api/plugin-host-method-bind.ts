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

export type ReservedHostCall<T> = {
  execute(): Promise<T>
  release?(result: T): Promise<void>
  discard?(): void
}

export type PreparedPluginHostCall =
  | { ok: false; issue: string }
  | {
      ok: true
      params: unknown
      admit(ctx: PluginHostMethodContext): {
        execute(): Promise<{ value: unknown; release?: () => Promise<void> } | null>
        discard?: () => void
      }
    }

export type BoundPluginHostMethod = {
  spec: PluginHostMethodSpec
  prepare: (params: unknown) => PreparedPluginHostCall
}

export function bind<P extends z.ZodType, R extends z.ZodType>(
  spec: PluginHostMethodSpec<P, R>,
  handler: (params: z.output<P>, ctx: PluginHostMethodContext) => Promise<z.input<R>>
): BoundPluginHostMethod {
  return bindReserved(spec, (params, ctx) => ({ execute: () => handler(params, ctx) }))
}

/** Reserve ephemeral authority before the intent audit. Only execute may start the effect. */
export function bindReserved<P extends z.ZodType, R extends z.ZodType>(
  spec: PluginHostMethodSpec<P, R>,
  reserve: (params: z.output<P>, ctx: PluginHostMethodContext) => ReservedHostCall<z.input<R>>
): BoundPluginHostMethod {
  return {
    spec,
    prepare(raw) {
      const parsed = spec.params.safeParse(raw)
      if (!parsed.success) {
        const issue = parsed.error.issues[0]
        const path = issue?.path.join('.') || '(root)'
        return { ok: false, issue: `${path}: ${issue?.message ?? 'invalid params'}` }
      }
      return {
        ok: true,
        params: parsed.data,
        admit(ctx) {
          const call = reserve(parsed.data, ctx)
          return {
            async execute() {
              const value = await call.execute()
              const result = spec.result.safeParse(value)
              return result.success
                ? { value: result.data, release: call.release?.bind(call, value) }
                : null
            },
            discard: call.discard
          }
        }
      }
    }
  }
}
