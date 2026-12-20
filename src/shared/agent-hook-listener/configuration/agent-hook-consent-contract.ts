import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  AGENT_HOOK_CONSENT_TARGETS,
  type AgentHookConsentTarget,
  type AgentHookPrompt
} from './agent-hook-consent'
import type {
  AgentHookInstallFailureKind,
  AgentHookInstallSkipReason,
  AgentHookInstallState
} from './agent-hook-types'

export const AGENT_HOOK_CONSENT_ACTIONS = [
  'accept',
  'decline',
  'dismiss',
  'set_master',
  'set_agent',
  'retry'
] as const
export const AGENT_HOOK_CONSENT_RENDERER_SURFACES = ['desktop_card', 'settings'] as const
export const AGENT_HOOK_CONSENT_SURFACES = [
  ...AGENT_HOOK_CONSENT_RENDERER_SURFACES,
  'cli_prompt',
  'cli_non_interactive'
] as const
export const AGENT_HOOK_CONSENT_LAUNCH_SOURCES = [
  'desktop',
  'cli',
  'orchestration',
  'mobile',
  'automatic',
  'unknown'
] as const

export type AgentHookConsentAction = (typeof AGENT_HOOK_CONSENT_ACTIONS)[number]
export type AgentHookConsentRendererSurface = (typeof AGENT_HOOK_CONSENT_RENDERER_SURFACES)[number]
export type AgentHookConsentSurface = (typeof AGENT_HOOK_CONSENT_SURFACES)[number]
export type AgentHookConsentLaunchSource = (typeof AGENT_HOOK_CONSENT_LAUNCH_SOURCES)[number]

const ctxSchema = <T extends readonly [string, ...string[]]>(surfaces: T) =>
  z.strictObject({
    surface: z.enum(surfaces),
    launchSource: z.enum(AGENT_HOOK_CONSENT_LAUNCH_SOURCES),
    elapsedMs: z.number().int().min(0).max(86_400_000).optional()
  })

const rev = () => z.string().min(1).max(128)
const target = () => z.enum(AGENT_HOOK_CONSENT_TARGETS)

const buildAnswerSchema = (allowCliMaster: boolean) => {
  const cardCtx = ctxSchema(['desktop_card'] as const)
  const settingsCtx = ctxSchema(['settings'] as const)
  const masterCtx = ctxSchema(
    allowCliMaster
      ? (['settings', 'cli_prompt', 'cli_non_interactive'] as const)
      : (['settings'] as const)
  )
  return z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('accept'), revision: rev(), context: cardCtx }),
    z.strictObject({ action: z.literal('decline'), revision: rev(), context: cardCtx }),
    z.strictObject({ action: z.literal('dismiss'), revision: rev(), context: cardCtx }),
    z.strictObject({
      action: z.literal('set_master'),
      enabled: z.boolean(),
      revision: rev(),
      context: masterCtx
    }),
    z.strictObject({
      action: z.literal('set_agent'),
      agent: target(),
      enabled: z.boolean(),
      revision: rev(),
      context: settingsCtx
    }),
    z.strictObject({
      action: z.literal('retry'),
      agent: target().optional(),
      revision: rev(),
      context: ctxSchema(AGENT_HOOK_CONSENT_RENDERER_SURFACES)
    })
  ])
}

export const agentHookConsentContextSchema = lazyZodSchema(() =>
  ctxSchema(AGENT_HOOK_CONSENT_SURFACES)
)
export const agentHookConsentRendererContextSchema = lazyZodSchema(() =>
  ctxSchema(AGENT_HOOK_CONSENT_RENDERER_SURFACES)
)
export const agentHookConsentReadRequestSchema = lazyZodSchema(() =>
  z.strictObject({ includeStatus: z.boolean().optional() })
)
export const agentHookConsentOfferRequestSchema = lazyZodSchema(() =>
  z.strictObject({
    observedAgent: target().optional(),
    context: ctxSchema(AGENT_HOOK_CONSENT_RENDERER_SURFACES).optional()
  })
)
export const agentHookConsentAnswerRequestSchema = lazyZodSchema(() => buildAnswerSchema(true))
export const agentHookConsentRendererAnswerRequestSchema = lazyZodSchema(() =>
  buildAnswerSchema(false)
)

export type AgentHookConsentContext = z.infer<typeof agentHookConsentContextSchema>
export type AgentHookConsentRendererContext = z.infer<typeof agentHookConsentRendererContextSchema>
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
  prompt: AgentHookPrompt | null
  hooksEnabled: boolean
  excludedAgents: AgentHookConsentTarget[]
  disabledAgents: AgentHookConsentTarget[]
  hostKind: 'local'
}

export type AgentHookConsentRowDisposition = 'shared_retained' | 'conflict' | 'applies_on_launch'

export type AgentHookConsentInstallRow = {
  agent: AgentHookConsentTarget
  state: AgentHookInstallState
  managedHooksPresent: boolean
  configPath: string
  detail: string | null
  skipReason?: AgentHookInstallSkipReason
  failureKind?: AgentHookInstallFailureKind
  disposition?: AgentHookConsentRowDisposition
}

export type AgentHookConsentReadResult =
  | { status: 'inactive' }
  | { status: 'active'; snapshot: AgentHookConsentSnapshot; rows?: AgentHookConsentInstallRow[] }
  | { status: 'error'; error: AgentHookConsentError }

export type AgentHookConsentOfferResult =
  | { status: 'inactive' }
  | { status: 'closed'; ask: false; snapshot: AgentHookConsentSnapshot }
  | { status: 'offer'; ask: true; revision: string; snapshot: AgentHookConsentSnapshot }
  | { status: 'error'; error: AgentHookConsentError }

export type AgentHookConsentAnswerResult =
  | { status: 'inactive' }
  | { status: 'stale'; snapshot: AgentHookConsentSnapshot; rows: [] }
  | {
      status: 'answered'
      action: AgentHookConsentAction
      agent?: AgentHookConsentTarget
      enabled?: boolean
      // On partial master-off failure `hooksEnabled` stays true with removed agents in `excludedAgents` and failed agents still enabled.
      snapshot: AgentHookConsentSnapshot
      rows: AgentHookConsentInstallRow[]
    }
  | { status: 'error'; error: AgentHookConsentError }

export const isActionAllowedForConsentSurface = (
  action: AgentHookConsentAction,
  surface: AgentHookConsentSurface
): boolean =>
  action === 'accept' || action === 'decline' || action === 'dismiss'
    ? surface === 'desktop_card'
    : action === 'set_agent'
      ? surface === 'settings'
      : action === 'retry'
        ? surface === 'desktop_card' || surface === 'settings'
        : surface === 'settings' || surface === 'cli_prompt' || surface === 'cli_non_interactive'
