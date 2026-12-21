import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import * as c from './agent-hook-consent'
import type { AgentHookInstallStatus } from './agent-hook-types'

const R_SURF = ['desktop_card', 'settings'] as const
const SURFACES = ['desktop_card', 'settings', 'cli_prompt', 'cli_non_interactive'] as const
const SOURCES = ['desktop', 'cli', 'orchestration', 'mobile', 'automatic', 'unknown'] as const
const ACTIONS = ['accept', 'decline', 'dismiss', 'set_master', 'set_agent', 'retry'] as const
export type AgentHookConsentAction = (typeof ACTIONS)[number]
export type AgentHookConsentRendererSurface = (typeof R_SURF)[number]
export type AgentHookConsentSurface = (typeof SURFACES)[number]
export type AgentHookConsentLaunchSource = (typeof SOURCES)[number]
export const AGENT_HOOK_CONSENT_ACTIONS = ACTIONS
export const AGENT_HOOK_CONSENT_RENDERER_SURFACES = R_SURF
export const AGENT_HOOK_CONSENT_SURFACES = SURFACES
export const AGENT_HOOK_CONSENT_LAUNCH_SOURCES = SOURCES

const ctx = <T extends readonly [string, ...string[]]>(s: T) =>
  z.strictObject({
    surface: z.enum(s),
    launchSource: z.enum(SOURCES),
    elapsedMs: z.number().int().min(0).max(86_400_000).optional()
  })
const answer = (cli: boolean) => {
  const revision = z.string().min(1).max(128)
  const agent = z.enum(c.AGENT_HOOK_CONSENT_TARGETS)
  const enabled = z.boolean()
  const card = (a: 'accept' | 'decline' | 'dismiss') =>
    z.strictObject({ action: z.literal(a), revision, context: ctx(['desktop_card']) })
  const mCtx = ctx(cli ? ['settings', 'cli_prompt', 'cli_non_interactive'] : ['settings'])
  return z.discriminatedUnion('action', [
    card('accept'),
    card('decline'),
    card('dismiss'),
    z.strictObject({ action: z.literal('set_master'), enabled, revision, context: mCtx }),
    z.strictObject({
      action: z.literal('set_agent'),
      agent,
      enabled,
      revision,
      context: ctx(['settings'])
    }),
    z.strictObject({
      action: z.literal('retry'),
      agent: agent.optional(),
      revision,
      context: ctx(R_SURF)
    })
  ])
}

const readReq = () => z.strictObject({ includeStatus: z.boolean().optional() })
const offerReq = () =>
  z.strictObject({
    observedAgent: z.enum(c.AGENT_HOOK_CONSENT_TARGETS).optional(),
    context: ctx(R_SURF).optional()
  })
export const agentHookConsentReadRequestSchema = lazyZodSchema(readReq)
export const agentHookConsentOfferRequestSchema = lazyZodSchema(offerReq)
export const agentHookConsentAnswerRequestSchema = lazyZodSchema(() => answer(true))
export const agentHookConsentRendererAnswerRequestSchema = lazyZodSchema(() => answer(false))
export type AgentHookConsentReadRequest = z.infer<typeof agentHookConsentReadRequestSchema>
export type AgentHookConsentOfferRequest = z.infer<typeof agentHookConsentOfferRequestSchema>
export type AgentHookConsentAnswerRequest = z.infer<typeof agentHookConsentAnswerRequestSchema>
export type AgentHookConsentRendererAnswerRequest = z.infer<
  typeof agentHookConsentRendererAnswerRequestSchema
>
export type AgentHookConsentError = {
  stage: 'consent_read' | 'consent_write' | 'presence' | 'remove' | 'ipc'
  code: 'invalid_request' | 'unavailable' | 'read_failed' | 'write_failed'
}
export type AgentHookConsentSnapshot = {
  revision: string
  prompt: c.AgentHookPrompt | null
  hooksEnabled: boolean
  excludedAgents: c.AgentHookConsentTarget[]
  disabledAgents: c.AgentHookConsentTarget[]
  hostKind: 'local'
}
export type AgentHookConsentRowDisposition = 'shared_retained' | 'conflict' | 'applies_on_launch'
export type AgentHookConsentInstallRow = Omit<AgentHookInstallStatus, 'agent'> & {
  agent: c.AgentHookConsentTarget
  disposition?: AgentHookConsentRowDisposition
}
type Snap = AgentHookConsentSnapshot
type Row = AgentHookConsentInstallRow
type Base = { status: 'inactive' } | { status: 'error'; error: AgentHookConsentError }
export type AgentHookConsentReadResult = Base | { status: 'active'; snapshot: Snap; rows?: Row[] }
export type AgentHookConsentOfferResult =
  | Base
  | { status: 'closed'; ask: false; snapshot: Snap }
  | { status: 'offer'; ask: true; revision: string; snapshot: Snap }
export type AgentHookConsentAnswerResult =
  | Base
  | { status: 'stale'; snapshot: Snap; rows: [] }
  | {
      status: 'answered'
      action: AgentHookConsentAction
      agent?: c.AgentHookConsentTarget
      enabled?: boolean
      snapshot: Snap
      rows: Row[]
    }

export const isActionAllowedForConsentSurface = (
  a: AgentHookConsentAction,
  s: AgentHookConsentSurface
): boolean =>
  a === 'set_master'
    ? s !== 'desktop_card'
    : a === 'set_agent'
      ? s === 'settings'
      : a === 'retry'
        ? s === 'desktop_card' || s === 'settings'
        : s === 'desktop_card'
