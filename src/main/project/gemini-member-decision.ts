import type {
  ProjectMemberDecisionContext,
  ProjectMemberDecisionResult
} from '#shared/project/member-selection/project-member-decision'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { isPlainRecord } from '#shared/validation/plain-record'
import { cancelUnreadResponseBody } from '../lib/unread-response-body'
import { resolveSidecarHostBaseEnv } from '../native-chat/prompt-suggestions/prompt-suggestion-sidecar-cli-env'
import type { CommitMessageAgentEnvironmentResolvers } from '../text-generation/execution/commit-message-agent-environment'

const GEMINI_DECISIONS_URL = 'https://generativelanguage.googleapis.com/v1beta/decisions'
const GEMINI_DECISION_MODEL = 'gemini-decision-2'
const GEMINI_DECISION_TIMEOUT_MS = 10_000

async function resolveGeminiDecisionApiKey(input: {
  readGeminiApiKey?: () => Promise<string | null>
  settings: Partial<GlobalSettings> | undefined
  agentEnvResolvers: CommitMessageAgentEnvironmentResolvers | undefined
  signal?: AbortSignal
}): Promise<string | null> {
  const settingKey = input.settings?.agentDefaultEnv?.antigravity?.GEMINI_API_KEY?.trim()
  if (settingKey) {
    return settingKey
  }
  const storedKey = await input.readGeminiApiKey?.().catch(() => null)
  if (storedKey?.trim()) {
    return storedKey.trim()
  }
  const directEnvKey = process.env.GEMINI_API_KEY?.trim()
  if (directEnvKey) {
    return directEnvKey
  }
  const hostEnv = await resolveSidecarHostBaseEnv(input.agentEnvResolvers, undefined, input.signal)
  return hostEnv?.GEMINI_API_KEY?.trim() || null
}

function buildGeminiDecisionInput(context: ProjectMemberDecisionContext): string {
  return [
    context.projectName ? `Project: ${context.projectName}` : null,
    context.workspaceName ? `Workspace: ${context.workspaceName}` : null,
    context.branchName ? `Branch: ${context.branchName}` : null,
    context.workItemTitle ? `Work item: ${context.workItemTitle}` : null,
    context.workItemSummary ? `Summary:\n${context.workItemSummary}` : null,
    context.note ? `Note:\n${context.note}` : null,
    context.prompt ? `Prompt:\n${context.prompt}` : null
  ]
    .filter((part): part is string => Boolean(part))
    .join('\n\n')
}

export async function tryGeminiDecisionModel(input: {
  context: ProjectMemberDecisionContext
  settings: Partial<GlobalSettings> | undefined
  agentEnvResolvers: CommitMessageAgentEnvironmentResolvers | undefined
  readGeminiApiKey?: () => Promise<string | null>
  fetchDecision?: (url: string, init?: RequestInit) => Promise<Response>
  onFailure: () => void
  onSuccess: () => void
  signal?: AbortSignal
}): Promise<ProjectMemberDecisionResult | null> {
  const apiKey = await resolveGeminiDecisionApiKey(input)
  if (!apiKey || input.signal?.aborted) {
    return null
  }
  const optionalMembers = input.context.members.filter(
    (member) => !member.isRequired && member.id !== input.context.requiredMemberId
  )
  const questions = Object.fromEntries(
    optionalMembers.map((member) => [
      member.id,
      {
        type: 'noul' as const,
        instructions: `Should repository "${member.displayName}"${member.relativePath ? ` (path: ${member.relativePath})` : ''}${member.description ? ` — ${member.description}` : ''} be included to implement or test this task?`
      }
    ])
  )
  const fetcher = input.fetchDecision ?? fetch
  const timeoutSignal = AbortSignal.timeout(GEMINI_DECISION_TIMEOUT_MS)
  const requestSignal = input.signal
    ? AbortSignal.any([input.signal, timeoutSignal])
    : timeoutSignal
  try {
    const response = await fetcher(GEMINI_DECISIONS_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify({
        model: GEMINI_DECISION_MODEL,
        input: buildGeminiDecisionInput(input.context),
        questions
      }),
      redirect: 'error',
      signal: requestSignal
    })
    if (!response.ok) {
      await cancelUnreadResponseBody(response)
      input.onFailure()
      return null
    }
    const payload: unknown = await response.json()
    const answers =
      isPlainRecord(payload) && isPlainRecord(payload.answers) ? payload.answers : null
    if (!answers) {
      input.onFailure()
      return null
    }
    const selected = new Set<string>()
    for (const member of input.context.members) {
      if (member.isRequired || member.id === input.context.requiredMemberId) {
        selected.add(member.id)
        continue
      }
      const answer = answers[member.id]
      if (
        !isPlainRecord(answer) ||
        typeof answer.noul !== 'number' ||
        !Number.isFinite(answer.noul)
      ) {
        input.onFailure()
        return null
      }
      if (answer.noul >= 0.5) {
        selected.add(member.id)
      }
    }
    const selectedGitMemberIds = input.context.members
      .filter((member) => selected.has(member.id))
      .map((member) => member.id)
    if (selectedGitMemberIds.length === 0) {
      input.onFailure()
      return null
    }
    input.onSuccess()
    return {
      available: true,
      selectedGitMemberIds,
      agentId: 'gemini',
      model: GEMINI_DECISION_MODEL
    }
  } catch {
    if (input.signal?.aborted) {
      return null
    }
    input.onFailure()
    return null
  }
}
