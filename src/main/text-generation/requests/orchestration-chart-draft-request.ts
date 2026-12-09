import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isTuiAgent } from '../../../shared/agent-launch/catalog/tui-agent-config'
import {
  buildChartDraftPrompt,
  parseChartDraftResponse
} from '../../../shared/orchestration/charts/chart-draft-prompt'
import type {
  ChartShape,
  OrchestrationChartBlueprint
} from '../../../shared/orchestration/charts/chart-schema'
import {
  getCommitMessageAgentSpec,
  isNamingOnlyTextAgent,
  resolveCommitMessageAgentChoice
} from '../../../shared/source-control/ai/generation/commit-message-agent-spec'
import type { ResolvedSourceControlAiGenerationParams } from '../../../shared/source-control/ai/source-control-ai-operation-resolution'
import { runGenerationRequest } from '../agent-generation-request'
import { resolveCommitMessageSettings } from '../commit-message-text-generation'
import {
  prepareLocalCommitMessageAgentEnv,
  type CommitMessageAgentEnvironmentResolvers
} from '../execution/commit-message-agent-environment'
import { spawnSourceControlAgent } from '../execution/source-control-agent-launch'
import { isToolFreeChartDraftAgent } from '../policies/source-control-read-only-policy'
import { cancelLocalGeneration } from '../execution/source-control-generation-lanes'

export type GenerateChartDraftResult =
  | { ok: true; blueprint: OrchestrationChartBlueprint; agentLabel?: string }
  | { ok: false; error: string; canceled?: boolean }

function draftFolder(): string {
  return join(tmpdir(), 'orca-chart-draft')
}

const CHART_DRAFT_AGENT_CANDIDATES = ['claude', 'antigravity', 'dsh'] as const

export function resolveDraftGenerationParams(
  input: { agentId?: string; model?: string },
  settings: Parameters<typeof resolveCommitMessageSettings>[0]
): { ok: true; params: ResolvedSourceControlAiGenerationParams } | { ok: false; error: string } {
  const requestedAgent = input.agentId?.trim()
  if (requestedAgent) {
    if (requestedAgent === 'custom') {
      return {
        ok: false,
        error: 'Custom shell commands are not permitted for AI chart drafting.'
      }
    }
    const spec =
      isTuiAgent(requestedAgent) && isToolFreeChartDraftAgent(requestedAgent)
        ? getCommitMessageAgentSpec(requestedAgent)
        : undefined
    if (!spec || isNamingOnlyTextAgent(requestedAgent)) {
      return {
        ok: false,
        error: `Agent "${requestedAgent}" does not support strictly tool-free AI chart drafting.`
      }
    }
    return {
      ok: true,
      params: {
        agentId: spec.id,
        model: input.model?.trim() || spec.defaultModelId,
        usesOrcaDefaultModel: !input.model?.trim(),
        agentCommandOverride: settings.agentCmdOverrides?.[spec.id]
      }
    }
  }

  const resolved = resolveCommitMessageSettings(settings, undefined, 'commitMessage')
  if (
    resolved.ok &&
    resolved.params.agentId !== 'custom' &&
    isToolFreeChartDraftAgent(resolved.params.agentId) &&
    !isNamingOnlyTextAgent(resolved.params.agentId)
  ) {
    return input.model?.trim()
      ? {
          ok: true,
          params: {
            ...resolved.params,
            model: input.model.trim(),
            usesOrcaDefaultModel: false
          }
        }
      : resolved
  }

  const disabled = new Set(settings.disabledTuiAgents ?? [])
  const preferredToolFree =
    settings.defaultTuiAgent &&
    isTuiAgent(settings.defaultTuiAgent) &&
    isToolFreeChartDraftAgent(settings.defaultTuiAgent) &&
    !disabled.has(settings.defaultTuiAgent)
      ? resolveCommitMessageAgentChoice(
          undefined,
          settings.defaultTuiAgent,
          settings.disabledTuiAgents
        )
      : undefined
  const fallbackChoice =
    preferredToolFree ?? CHART_DRAFT_AGENT_CANDIDATES.find((candidate) => !disabled.has(candidate))
  const fallbackSpec =
    fallbackChoice &&
    fallbackChoice !== 'custom' &&
    isToolFreeChartDraftAgent(fallbackChoice) &&
    !isNamingOnlyTextAgent(fallbackChoice)
      ? getCommitMessageAgentSpec(fallbackChoice)
      : undefined
  if (!fallbackSpec) {
    return {
      ok: false,
      error:
        resolved.ok && resolved.params.agentId === 'custom'
          ? 'Custom shell commands are not permitted for AI chart drafting. Select a tool-free built-in CLI agent (Claude, Antigravity, or DSH).'
          : 'No tool-free built-in CLI agent (Claude, Antigravity, or DSH) is enabled for AI chart drafting.'
    }
  }
  return {
    ok: true,
    params: {
      agentId: fallbackSpec.id,
      model: input.model?.trim() || fallbackSpec.defaultModelId,
      usesOrcaDefaultModel: !input.model?.trim(),
      agentCommandOverride: settings.agentCmdOverrides?.[fallbackSpec.id]
    }
  }
}

export async function generateOrchestrationChartDraft(
  input: {
    prompt: string
    shape: ChartShape
    agentId?: string
    model?: string
    availableAgents?: readonly string[]
    signal?: AbortSignal
  },
  deps: {
    getSettings: () => Parameters<typeof resolveCommitMessageSettings>[0]
    getAgentEnvResolvers: () => CommitMessageAgentEnvironmentResolvers | undefined
  }
): Promise<GenerateChartDraftResult> {
  if (input.signal?.aborted) {
    return { ok: false, error: 'Chart draft request was cancelled.', canceled: true }
  }
  const resolved = resolveDraftGenerationParams(input, deps.getSettings())
  if (!resolved.ok) {
    return { ok: false, error: resolved.error }
  }
  const prepared = await prepareLocalCommitMessageAgentEnv(
    resolved.params.agentId,
    deps.getAgentEnvResolvers()
  )
  if (!prepared.ok) {
    return { ok: false, error: prepared.error }
  }
  if (input.signal?.aborted) {
    return { ok: false, error: 'Chart draft request was cancelled.', canceled: true }
  }

  const cwd = draftFolder()
  await mkdir(cwd, { recursive: true })
  const laneId = randomUUID()
  const onAbort = () => cancelLocalGeneration('orchestration-chart-draft', cwd, laneId)
  input.signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const generated = await runGenerationRequest({
      params: resolved.params,
      prompt: buildChartDraftPrompt({
        prompt: input.prompt,
        shape: input.shape,
        availableAgents: input.availableAgents
      }),
      target: {
        kind: 'local',
        cwd,
        laneId,
        ...(prepared.env ? { env: prepared.env } : {})
      },
      operation: 'orchestration-chart-draft',
      spawnAgent: spawnSourceControlAgent,
      shouldExecute: () => !input.signal?.aborted
    })
    if (!generated.success) {
      return {
        ok: false,
        error: generated.error,
        ...(generated.canceled ? { canceled: true } : {})
      }
    }
    const parsed = parseChartDraftResponse(generated.rawOutput, {
      targetShape: input.shape,
      fallbackAgentId: resolved.params.agentId === 'custom' ? 'auto' : resolved.params.agentId
    })
    if (!parsed.ok) {
      return parsed
    }
    return {
      ok: true,
      blueprint: parsed.blueprint,
      ...(generated.agentLabel ? { agentLabel: generated.agentLabel } : {})
    }
  } finally {
    input.signal?.removeEventListener('abort', onAbort)
  }
}
