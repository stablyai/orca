import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  AGENT_HOOK_CONSENT_TARGETS,
  type AgentHookConsent,
  type AgentHookConsentTarget,
  type AgentHookPrompt
} from './agent-hook-consent'
import type {
  AgentHookInstallFailureKind,
  AgentHookInstallSkipReason,
  AgentHookInstallState
} from './agent-hook-types'

export const AGENT_HOOK_CONSENT_CHOICES = [
  'install',
  'install_all',
  'dont_ask_again',
  'dismiss',
  'settings_remove'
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

export type AgentHookConsentChoice = (typeof AGENT_HOOK_CONSENT_CHOICES)[number]
export type AgentHookConsentRendererSurface = (typeof AGENT_HOOK_CONSENT_RENDERER_SURFACES)[number]
export type AgentHookConsentSurface = (typeof AGENT_HOOK_CONSENT_SURFACES)[number]
export type AgentHookConsentLaunchSource = (typeof AGENT_HOOK_CONSENT_LAUNCH_SOURCES)[number]

const buildContextSchema = () =>
  z.strictObject({
    surface: z.enum(AGENT_HOOK_CONSENT_SURFACES),
    launchSource: z.enum(AGENT_HOOK_CONSENT_LAUNCH_SOURCES),
    elapsedMs: z.number().int().min(0).max(86_400_000).optional()
  })

const buildRendererContextSchema = () =>
  z.strictObject({
    surface: z.enum(AGENT_HOOK_CONSENT_RENDERER_SURFACES),
    launchSource: z.enum(AGENT_HOOK_CONSENT_LAUNCH_SOURCES),
    elapsedMs: z.number().int().min(0).max(86_400_000).optional()
  })

export const agentHookConsentContextSchema = lazyZodSchema(buildContextSchema)

export const agentHookConsentReadRequestSchema = lazyZodSchema(() => z.strictObject({}))

export const agentHookConsentOfferRequestSchema = lazyZodSchema(() =>
  z.strictObject({
    agent: z.enum(AGENT_HOOK_CONSENT_TARGETS),
    context: buildRendererContextSchema().optional()
  })
)

export const agentHookConsentAnswerRequestSchema = lazyZodSchema(() =>
  z.strictObject({
    choice: z.enum(AGENT_HOOK_CONSENT_CHOICES),
    agent: z.enum(AGENT_HOOK_CONSENT_TARGETS),
    revision: z.string().min(1).max(128),
    context: buildContextSchema()
  })
)

export const agentHookConsentRendererAnswerRequestSchema = lazyZodSchema(() =>
  z.strictObject({
    choice: z.enum(AGENT_HOOK_CONSENT_CHOICES),
    agent: z.enum(AGENT_HOOK_CONSENT_TARGETS),
    revision: z.string().min(1).max(128),
    context: buildRendererContextSchema()
  })
)

export type AgentHookConsentContext = z.infer<typeof agentHookConsentContextSchema>
export type AgentHookConsentOfferRequest = z.infer<typeof agentHookConsentOfferRequestSchema>
export type AgentHookConsentAnswerRequest = z.infer<typeof agentHookConsentAnswerRequestSchema>
export type AgentHookConsentRendererAnswerRequest = z.infer<
  typeof agentHookConsentRendererAnswerRequestSchema
>
export type AgentHookConsentError = {
  stage: 'consent_read' | 'consent_write' | 'presence' | 'ipc'
  code: 'invalid_request' | 'unavailable' | 'read_failed' | 'write_failed'
}

export type AgentHookConsentSnapshot = {
  revision: string
  prompt: AgentHookPrompt | null
  consent: AgentHookConsent
  hooksEnabled: boolean
  disabledAgents: AgentHookConsentTarget[]
  hostKind: 'local'
}

export type AgentHookConsentInstallRow = {
  agent: AgentHookConsentTarget
  state: AgentHookInstallState
  managedHooksPresent: boolean
  configPath: string
  skipReason?: AgentHookInstallSkipReason
  failureKind?: AgentHookInstallFailureKind
}

export type AgentHookConsentReadResult =
  | { status: 'inactive' }
  | { status: 'active'; snapshot: AgentHookConsentSnapshot }
  | { status: 'error'; error: AgentHookConsentError }

export type AgentHookConsentOfferResult =
  | { status: 'inactive' }
  | { status: 'closed'; ask: false; snapshot: AgentHookConsentSnapshot }
  | {
      status: 'offer'
      ask: true
      agent: AgentHookConsentTarget
      agents: AgentHookConsentTarget[]
      configPath: string
      revision: string
      snapshot: AgentHookConsentSnapshot
    }
  | { status: 'error'; error: AgentHookConsentError }

export type AgentHookConsentAnswerResult =
  | { status: 'inactive' }
  | { status: 'stale'; snapshot: AgentHookConsentSnapshot; rows: [] }
  | {
      status: 'answered'
      choice: AgentHookConsentChoice
      agent: AgentHookConsentTarget
      snapshot: AgentHookConsentSnapshot
      rows: AgentHookConsentInstallRow[]
    }
  | { status: 'error'; error: AgentHookConsentError }

export const isChoiceAllowedForConsentSurface = (
  choice: AgentHookConsentChoice,
  surface: AgentHookConsentSurface
): boolean =>
  surface === 'settings'
    ? choice === 'install' || choice === 'settings_remove'
    : // The card's failed state declines only the agents it just tried to install.
      choice !== 'settings_remove' || surface === 'desktop_card'
