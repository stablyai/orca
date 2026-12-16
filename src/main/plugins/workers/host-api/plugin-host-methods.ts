import { ZodError } from 'zod'
import { getBoundPluginHostMethod, type PluginHostServices } from './plugin-host-method-bindings'
import { isQualifiedPluginKey } from '../../../../shared/plugins/manifest/plugin-manifest'
import {
  gatePluginHostCall as decidePluginHostCall,
  missingPluginParamCapability
} from '../../../../shared/plugins/capabilities/plugin-capability-gate'
import type { PluginCapabilityKind } from '../../../../shared/plugins/capabilities/plugin-capabilities'
import { isPluginJsonObject } from '../../../../shared/plugins/manifest/plugin-json-object'
import type {
  PluginHostCallOutcome,
  PluginSurface
} from '../../../../shared/plugins/frames/plugin-protocol'
import type { PluginAuditEntry, PluginAuditLog } from '../../logging/plugin-audit-log'
import {
  PLUGIN_RUNTIME_FAILURE_CODES_SINCE,
  PluginHostCallError,
  PluginRuntimeCallError,
  UNSCOPED_PLUGIN_HOST_CALL,
  type PluginHostCallScope
} from './plugin-host-call-scope'

/**
 * Host API 1 handler bindings — the one place plugin-originated calls
 * (panel bridge, worker hostCall, serve RPC relay) execute. Handlers
 * delegate to runtime services through the structural `PluginHostServices`
 * interface, so this module stays electron-free and the relay conformance
 * suite can run the identical chokepoint against a fake service set.
 */

export type ExecutePluginHostCallInput = {
  /** Qualified plugin key, bound host-side from authenticated identity. */
  pluginId: string
  method: string
  params: unknown
  surface: PluginSurface
  /** Consented capability kinds; null = unknown/disabled/consent-stale. */
  grantedCapabilities: readonly PluginCapabilityKind[] | null
  /** A development plugin, which may call proposed methods. */
  allowProposed?: boolean
  services: PluginHostServices | null
  audit?: Pick<PluginAuditLog, 'record'>
  /** Re-checked right before the side effect; absent only in tests and the relay suite. */
  scope?: PluginHostCallScope
}

export async function executePluginHostCall(
  input: ExecutePluginHostCallInput
): Promise<PluginHostCallOutcome> {
  if (!isQualifiedPluginKey(input.pluginId)) {
    return { ok: false, code: 'invalid_request', error: 'invalid qualified plugin key' }
  }
  const gate = decidePluginHostCall(
    {
      grantedCapabilities: input.grantedCapabilities,
      surface: input.surface,
      allowProposed: input.allowProposed
    },
    input.method
  )
  if (!gate.granted) {
    return { ok: false, code: gate.code, error: gate.error }
  }
  const bound = getBoundPluginHostMethod(input.method)
  if (!bound) {
    return { ok: false, code: 'unknown_method', error: `unknown host method: ${input.method}` }
  }
  const prepared = bound.prepare(input.params)
  if (!prepared.ok) {
    return { ok: false, code: 'invalid_params', error: prepared.issue }
  }
  const missing = missingPluginParamCapability(
    bound.spec,
    prepared.params,
    input.grantedCapabilities ?? []
  )
  if (missing) {
    return {
      ok: false,
      code: 'capability_denied',
      error: `${missing.param} needs the "${missing.capability}" capability`
    }
  }
  const services = input.services
  if (!services) {
    return { ok: false, code: 'unavailable', error: 'runtime is not available' }
  }
  const auditMutation = async (outcome: PluginAuditEntry['outcome']): Promise<void> => {
    if (bound.spec.mutation && input.audit) {
      await input.audit.record({
        ts: Date.now(),
        actor: `plugin:${input.pluginId}`,
        method: input.method,
        summary: summarizeParams(input.method, prepared.params),
        outcome
      })
    }
  }
  const scope = input.scope ?? UNSCOPED_PLUGIN_HOST_CALL
  let attempted = false
  let discard: (() => void) | undefined
  try {
    if (bound.spec.mutation && !input.audit) {
      return { ok: false, code: 'unavailable', error: 'mutation audit log is not available' }
    }
    const admit = () =>
      prepared.admit({ pluginId: input.pluginId, surface: input.surface, services, scope })
    let call: ReturnType<typeof admit>
    try {
      call = admit()
    } catch (error) {
      // Refused reservations still go through the mutation audit.
      call = {
        execute: async () => {
          throw error
        }
      }
    }
    discard = call.discard
    if (bound.spec.mutation) {
      try {
        await auditMutation('attempt')
        attempted = true
      } catch {
        return {
          ok: false,
          code: 'action_failed',
          error: 'mutation audit log could not be written'
        }
      }
    }
    scope.assertActive()
    const validated = await call.execute()
    if (!validated) {
      await auditMutation('error').catch(() => undefined)
      // Malformed host results must not leak unvalidated shapes through any plugin transport.
      return {
        ok: false,
        code: 'action_failed',
        error: `internal: malformed ${input.method} result`
      }
    }
    const { release } = validated
    if (release) {
      if (release !== 'cancelled') {
        await auditMutation('authorized').catch(() => {
          throw new PluginHostCallError('action_failed', 'mutation audit log could not be written')
        })
        await release.verify()
      }
      scope.assertActive()
      scope.signal?.throwIfAborted()
      if (release === 'cancelled') {
        void auditMutation('cancelled').catch(() => undefined)
        return { ok: true, value: validated.value }
      }
      release.commit()
      // Do not yield between final authorization and returning the selection.
      void auditMutation('ok').catch(() => undefined)
    } else {
      await auditMutation('ok').catch(() => undefined)
    }
    discard = undefined
    return { ok: true, value: validated.value }
  } catch (error) {
    if (attempted) {
      await auditMutation('error').catch(() => undefined)
    }
    if (error instanceof ZodError) {
      // A runtime answer Orca's own binding did not expect; its shape is internal.
      scope.log?.(`${input.method}: unexpected runtime answer: ${error.message}`)
      return {
        ok: false,
        code: 'action_failed',
        error: `internal: malformed ${input.method} answer`
      }
    }
    if (error instanceof PluginHostCallError) {
      if (error.detail) {
        scope.log?.(`${input.method}: ${error.detail}`)
      }
      const { message, retryAfterMs } = error
      const code =
        error instanceof PluginRuntimeCallError &&
        callMinor(bound.spec, input.params) < PLUGIN_RUNTIME_FAILURE_CODES_SINCE
          ? 'action_failed'
          : error.code
      return {
        ok: false,
        code,
        error: message,
        ...(retryAfterMs === undefined ? {} : { retryAfterMs })
      }
    }
    return {
      ok: false,
      code: 'action_failed',
      error: error instanceof Error ? error.message : String(error)
    }
  } finally {
    discard?.()
  }
}

function summarizeParams(method: string, params: unknown): string {
  const record = isPluginJsonObject(params) ? params : {}
  switch (method) {
    case 'terminal.sendText': {
      const text = typeof record.text === 'string' ? record.text : ''
      return `terminal=${String(record.terminalId)} bytes=${Buffer.byteLength(text, 'utf8')} enter=${record.enter === true}`
    }
    case 'terminal.focus':
    case 'terminal.close':
      return `terminal=${String(record.terminalId)}`
    case 'workspace.create':
      return `project=${String(record.projectId)} agent=${String(record.agent ?? 'none')} promptChars=${textLength(record.prompt)} setup=${String(record.setup ?? 'default')} open=${record.open === true}`
    case 'project.setHidden':
      return `project=${String(record.projectId)} host=${String(record.hostId ?? 'any')} hidden=${record.hidden === true}`
    case 'agent.resume':
      return `workspace=${String(record.workspaceId)} agent=${String(record.agent)} session=${String(record.sessionId)}`
    case 'automation.create':
      return `${record.workspaceId ? `workspace=${String(record.workspaceId)}` : `project=${String(record.projectId)}`} agent=${String(record.agent)} promptChars=${textLength(record.prompt)}`
    case 'automation.update':
      return `automation=${String(record.automationId)} fields=${Object.keys(record)
        .filter((key) => key !== 'automationId')
        .join(',')}`
    case 'automation.delete':
      return `automation=${String(record.automationId)}`
    case 'notifications.show': {
      const title = typeof record.title === 'string' ? record.title : ''
      return `titleChars=${title.length}`
    }
    case 'storage.set':
    case 'storage.delete':
    case 'secrets.set':
    case 'secrets.delete':
    case 'settings.set':
      return `key=${String(record.key)}`
    default:
      return ''
  }
}

function textLength(value: unknown): number {
  return typeof value === 'string' ? value.length : 0
}

/** The minor a call relies on: the method's, or a newer param's it passes. Why: a param added after
 *  the runtime failure codes reports them, while calls without it keep the codes they always had. */
function callMinor(
  spec: { since: number; paramsSince?: Readonly<Record<string, number>> },
  params: unknown
): number {
  const passed = isPluginJsonObject(params) ? params : {}
  return Math.max(
    spec.since,
    ...Object.entries(spec.paramsSince ?? {})
      .filter(([param]) => passed[param] !== undefined)
      .map(([, minor]) => minor)
  )
}
