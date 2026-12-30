import type { z } from 'zod'
import { PLUGIN_HOST_API } from '#shared/plugins/workers/plugin-host-api'
import type { PluginCapability } from '#shared/plugins/capabilities/plugin-capabilities'
import type { PluginHostCallScope } from './plugin-host-call-scope'
import {
  bind,
  type BoundPluginHostMethod,
  type PluginHostMethodContext
} from './plugin-host-method-bind'
import type { PluginActionConfirmation } from '../../consent/plugin-confirmation-subject'

export type PluginGoogleCalendarConfirmation = {
  kind: 'google.calendar'
  action: 'create' | 'update' | 'delete' | 'respond'
  accountEmail: string
  calendarId: string
  calendarName: string
  eventSummary?: string
  start?: string
  end?: string
  response?: 'accepted' | 'declined' | 'tentative'
  /** Description of what will change, shown before confirmation. */
  change?: string
}

export type PluginGoogleHostService = {
  accounts(ctx: PluginHostMethodContext, grant: PluginCapability, params: unknown): Promise<unknown>
  gmailSearch(
    ctx: PluginHostMethodContext,
    grant: PluginCapability,
    params: unknown
  ): Promise<unknown>
  gmailGet(ctx: PluginHostMethodContext, grant: PluginCapability, params: unknown): Promise<unknown>
  gmailGetAttachment(
    ctx: PluginHostMethodContext,
    grant: PluginCapability,
    params: unknown
  ): Promise<unknown>
  gmailCreateDraft(
    ctx: PluginHostMethodContext,
    grant: PluginCapability,
    params: unknown
  ): Promise<unknown>
  gmailUpdateDraft(
    ctx: PluginHostMethodContext,
    grant: PluginCapability,
    params: unknown
  ): Promise<unknown>
  gmailDeleteDraft(
    ctx: PluginHostMethodContext,
    grant: PluginCapability,
    params: unknown
  ): Promise<unknown>
  calendarList(
    ctx: PluginHostMethodContext,
    grant: PluginCapability,
    params: unknown
  ): Promise<unknown>
  calendarListEvents(
    ctx: PluginHostMethodContext,
    grant: PluginCapability,
    params: unknown
  ): Promise<unknown>
  calendarGetEvent(
    ctx: PluginHostMethodContext,
    grant: PluginCapability,
    params: unknown
  ): Promise<unknown>
  calendarFreeBusy(
    ctx: PluginHostMethodContext,
    grant: PluginCapability,
    params: unknown
  ): Promise<unknown>
  calendarCreateEvent(
    ctx: PluginHostMethodContext,
    grant: PluginCapability,
    params: unknown
  ): Promise<unknown>
  calendarUpdateEvent(
    ctx: PluginHostMethodContext,
    grant: PluginCapability,
    params: unknown
  ): Promise<unknown>
  calendarDeleteEvent(
    ctx: PluginHostMethodContext,
    grant: PluginCapability,
    params: unknown
  ): Promise<unknown>
  calendarRespondEvent(
    ctx: PluginHostMethodContext,
    grant: PluginCapability,
    params: unknown
  ): Promise<unknown>
  confirm?(input: {
    pluginId: string
    subject: PluginGoogleCalendarConfirmation
    scope: PluginHostCallScope
  }): Promise<PluginActionConfirmation>
}

const api = PLUGIN_HOST_API
const GOOGLE_CLIENT_CONFIRM_TIMEOUT_MS = 60_000

function grantOf(ctx: PluginHostMethodContext, kind: PluginCapability['kind']): PluginCapability {
  const grant = ctx.services.grantedCapabilities?.find((entry) => entry.kind === kind)
  if (!grant) {
    throw new Error(`the "${kind}" grant is missing from this call`)
  }
  return grant
}

export async function confirmGoogleCalendarMutation(
  ctx: PluginHostMethodContext,
  service: { confirm?: NonNullable<PluginGoogleHostService['confirm']> } | null,
  subject: PluginGoogleCalendarConfirmation
): Promise<'allowed' | 'cancelled' | 'unavailable' | 'timeout'> {
  const timeout = AbortSignal.timeout(GOOGLE_CLIENT_CONFIRM_TIMEOUT_MS)
  const signal = ctx.scope.signal ? AbortSignal.any([ctx.scope.signal, timeout]) : timeout
  const scope = { ...ctx.scope, signal }
  const ask = service?.confirm
  let answer: PluginActionConfirmation
  try {
    answer = ask
      ? await ask({ pluginId: ctx.pluginId, subject, scope })
      : ctx.services.confirm
        ? await ctx.services.confirm(ctx.pluginId, subject, scope)
        : 'unavailable'
  } catch {
    if (timeout.aborted && !ctx.scope.signal?.aborted) {
      return 'timeout'
    }
    return 'unavailable'
  }
  if (answer === 'allowed') {
    return 'allowed'
  }
  if (timeout.aborted && !ctx.scope.signal?.aborted) {
    return 'timeout'
  }
  return answer === 'cancelled' ? 'cancelled' : 'unavailable'
}

export async function requireGoogleCalendarConfirmation(
  ctx: PluginHostMethodContext,
  service: { confirm?: NonNullable<PluginGoogleHostService['confirm']> } | null,
  subject: PluginGoogleCalendarConfirmation
): Promise<boolean> {
  const result = await confirmGoogleCalendarMutation(ctx, service, subject)
  await ctx.services.audit?.record({
    ts: Date.now(),
    actor: `plugin:${ctx.pluginId}`,
    method: 'google.calendar.confirmation',
    summary: `action=${subject.action} result=${result}`,
    outcome: result === 'allowed' ? 'allowed' : result === 'timeout' ? 'timeout' : 'denied'
  })
  if (result !== 'allowed') {
    return false
  }
  ctx.scope.assertActive()
  return true
}

function service(ctx: PluginHostMethodContext): PluginGoogleHostService {
  const google = ctx.services.google
  if (!google) {
    throw new Error('Google is not available on this Orca host')
  }
  return google
}

const handler = <P extends z.ZodType>(
  method:
    | 'google.accounts.list'
    | 'google.gmail.search'
    | 'google.gmail.get'
    | 'google.gmail.getAttachment'
    | 'google.gmail.createDraft'
    | 'google.gmail.updateDraft'
    | 'google.gmail.deleteDraft'
    | 'google.calendar.list'
    | 'google.calendar.listEvents'
    | 'google.calendar.getEvent'
    | 'google.calendar.freeBusy'
    | 'google.calendar.createEvent'
    | 'google.calendar.updateEvent'
    | 'google.calendar.deleteEvent'
    | 'google.calendar.respondEvent',
  run: (
    ctx: PluginHostMethodContext,
    grant: PluginCapability,
    params: z.output<P>
  ) => Promise<unknown>
): BoundPluginHostMethod => {
  const spec = api[method]
  if (!spec.capability) {
    throw new Error('Google method has no capability')
  }
  const capability = spec.capability
  return bind(api[method], async (params, ctx) => {
    try {
      // SAFETY: bind has already parsed params with this exact P schema.
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bind parsed the params.
      const args = params as z.output<P>
      const result = await run(ctx, grantOf(ctx, capability), args)
      return result
    } catch (error) {
      if (
        error instanceof Error &&
        !('code' in error) &&
        !error.message.startsWith('Google is not available')
      ) {
        throw new Error('Google could not complete the request')
      }
      throw error
    }
  })
}

export const PLUGIN_GOOGLE_HANDLERS = {
  'google.accounts.list': handler('google.accounts.list', (ctx, grant) =>
    service(ctx).accounts(ctx, grant, {})
  ),
  'google.gmail.search': handler('google.gmail.search', (ctx, grant, params) =>
    service(ctx).gmailSearch(ctx, grant, params)
  ),
  'google.gmail.get': handler('google.gmail.get', (ctx, grant, params) =>
    service(ctx).gmailGet(ctx, grant, params)
  ),
  'google.gmail.getAttachment': handler('google.gmail.getAttachment', (ctx, grant, params) =>
    service(ctx).gmailGetAttachment(ctx, grant, params)
  ),
  'google.gmail.createDraft': handler('google.gmail.createDraft', (ctx, grant, params) =>
    service(ctx).gmailCreateDraft(ctx, grant, params)
  ),
  'google.gmail.updateDraft': handler('google.gmail.updateDraft', (ctx, grant, params) =>
    service(ctx).gmailUpdateDraft(ctx, grant, params)
  ),
  'google.gmail.deleteDraft': handler('google.gmail.deleteDraft', (ctx, grant, params) =>
    service(ctx).gmailDeleteDraft(ctx, grant, params)
  ),
  'google.calendar.list': handler('google.calendar.list', (ctx, grant, params) =>
    service(ctx).calendarList(ctx, grant, params)
  ),
  'google.calendar.listEvents': handler('google.calendar.listEvents', (ctx, grant, params) =>
    service(ctx).calendarListEvents(ctx, grant, params)
  ),
  'google.calendar.getEvent': handler('google.calendar.getEvent', (ctx, grant, params) =>
    service(ctx).calendarGetEvent(ctx, grant, params)
  ),
  'google.calendar.freeBusy': handler('google.calendar.freeBusy', (ctx, grant, params) =>
    service(ctx).calendarFreeBusy(ctx, grant, params)
  ),
  'google.calendar.createEvent': handler('google.calendar.createEvent', (ctx, grant, params) =>
    service(ctx).calendarCreateEvent(ctx, grant, params)
  ),
  'google.calendar.updateEvent': handler('google.calendar.updateEvent', (ctx, grant, params) =>
    service(ctx).calendarUpdateEvent(ctx, grant, params)
  ),
  'google.calendar.deleteEvent': handler('google.calendar.deleteEvent', (ctx, grant, params) =>
    service(ctx).calendarDeleteEvent(ctx, grant, params)
  ),
  'google.calendar.respondEvent': handler('google.calendar.respondEvent', (ctx, grant, params) =>
    service(ctx).calendarRespondEvent(ctx, grant, params)
  )
} satisfies Record<string, BoundPluginHostMethod>
