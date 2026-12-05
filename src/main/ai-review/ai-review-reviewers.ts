import {
  AI_REVIEW_AGENT_REVIEWERS,
  CODERABBIT_REVIEWER_ID,
  CUSTOM_REVIEWER_PREFIX,
  type AiReviewCustomReviewer,
  type AiReviewRange,
  type AiReviewReviewer
} from '../../shared/ai-review/ai-review-types'
import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import { getCommitMessageAgentSpec } from '../../shared/source-control/ai/generation/commit-message-agent-spec'
import type { ResolvedSourceControlAiGenerationParams } from '../../shared/source-control/ai/source-control-ai-operation-resolution'
import { detectAgentCommandsOnHost } from '../preflight/agent-command-detection'
import { detectInstalledAgents } from '../preflight/installed-agent-detection'
import { AiReviewCustomReviewerSchema } from '../../shared/ai-review/ai-review-schema'

const CODERABBIT_BINARY = 'coderabbit'

export type AiReviewHostContext = {
  wslDistro?: string
  agentCmdOverrides?: Partial<Record<TuiAgent, string>> | null
  customReviewers: readonly AiReviewCustomReviewer[]
}

function agentLabel(agentId: TuiAgent): string {
  return getCommitMessageAgentSpec(agentId)?.label ?? agentId
}

function notInstalled(label: string): string {
  return `${label} is not installed on this host.`
}

export async function listAiReviewReviewers(ctx: AiReviewHostContext): Promise<AiReviewReviewer[]> {
  const context = ctx.wslDistro ? { wslDistro: ctx.wslDistro } : undefined
  const [installed, commands] = await Promise.all([
    detectInstalledAgents(context, { agentCmdOverrides: ctx.agentCmdOverrides }).catch(
      (): string[] => []
    ),
    detectAgentCommandsOnHost([CODERABBIT_BINARY], { context }).catch(() => new Set<string>())
  ])
  const agents = AI_REVIEW_AGENT_REVIEWERS.map((id): AiReviewReviewer => {
    const label = agentLabel(id)
    const available = installed.includes(id)
    return {
      id,
      label,
      available,
      ...(available ? {} : { unavailableReason: notInstalled(label) })
    }
  })
  const coderabbitAvailable = commands.has(CODERABBIT_BINARY)
  const coderabbit: AiReviewReviewer = {
    id: CODERABBIT_REVIEWER_ID,
    label: 'CodeRabbit',
    available: coderabbitAvailable,
    ...(coderabbitAvailable ? {} : { unavailableReason: notInstalled('CodeRabbit CLI') })
  }
  const custom = ctx.customReviewers.map((reviewer): AiReviewReviewer => ({
    id: `${CUSTOM_REVIEWER_PREFIX}${reviewer.id}`,
    label: reviewer.label,
    available: true
  }))
  return [...agents, coderabbit, ...custom]
}

export type ResolvedAiReviewer =
  | { ok: true; label: string; params: ResolvedSourceControlAiGenerationParams }
  | { ok: false; label: string; error: string }

function coderabbitCommand(range: Exclude<AiReviewRange, { kind: 'snapshot' }>): string {
  // CodeRabbit reviews the repository itself; it answers in its own plain format (kept as one general note).
  return range.kind === 'branch'
    ? `${CODERABBIT_BINARY} review --plain --type committed --base ${range.baseRef}`
    : `${CODERABBIT_BINARY} review --plain --type uncommitted`
}

export function resolveAiReviewer(
  reviewerId: string,
  range: AiReviewRange,
  ctx: Pick<AiReviewHostContext, 'agentCmdOverrides' | 'customReviewers'>
): ResolvedAiReviewer {
  const agentId = AI_REVIEW_AGENT_REVIEWERS.find((id) => id === reviewerId)
  if (agentId) {
    const spec = getCommitMessageAgentSpec(agentId)
    const label = agentLabel(agentId)
    if (!spec) {
      return { ok: false, label, error: `${label} cannot run reviews.` }
    }
    const override = ctx.agentCmdOverrides?.[agentId]?.trim()
    return {
      ok: true,
      label,
      params: {
        agentId,
        model: spec.defaultModelId,
        usesOrcaDefaultModel: true,
        ...(override ? { agentCommandOverride: override } : {})
      }
    }
  }
  if (reviewerId === CODERABBIT_REVIEWER_ID) {
    if (range.kind === 'snapshot') {
      // CodeRabbit reads the repository itself; a snapshot checkout has no git metadata.
      return {
        ok: false,
        label: 'CodeRabbit',
        error: 'CodeRabbit cannot review a snapshot; it reviews the repository directly.'
      }
    }
    // The base goes into a command line; quotes or other shell characters would change its arguments.
    if (range.kind === 'branch' && !/^[\w./@+-]+$/.test(range.baseRef)) {
      return {
        ok: false,
        label: 'CodeRabbit',
        error: `CodeRabbit cannot review against ${range.baseRef}: pick a base without special characters.`
      }
    }
    return {
      ok: true,
      label: 'CodeRabbit',
      params: { agentId: 'custom', model: '', customAgentCommand: coderabbitCommand(range) }
    }
  }
  const custom = reviewerId.startsWith(CUSTOM_REVIEWER_PREFIX)
    ? ctx.customReviewers.find((entry) => `${CUSTOM_REVIEWER_PREFIX}${entry.id}` === reviewerId)
    : undefined
  if (custom) {
    return {
      ok: true,
      label: custom.label,
      params: { agentId: 'custom', model: '', customAgentCommand: custom.command }
    }
  }
  return { ok: false, label: reviewerId, error: `Unknown reviewer "${reviewerId}".` }
}

/** The host's saved custom reviewers; a malformed entry is skipped rather than run. */
export function readHostCustomReviewers(value: unknown): AiReviewCustomReviewer[] {
  return Array.isArray(value)
    ? value.flatMap((entry) => {
        const parsed = AiReviewCustomReviewerSchema.safeParse(entry)
        return parsed.success ? [parsed.data] : []
      })
    : []
}
