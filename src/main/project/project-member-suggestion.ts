import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { isTuiAgentEnabled } from '#shared/agent-launch/catalog/tui-agent-selection'
import { planAgentBinary } from '#shared/agent-launch/startup/agent-command-plan'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import {
  buildProjectMemberDecisionPrompt,
  hasProjectMemberDecisionTaskSignal,
  parseProjectMemberDecisionReply,
  type ProjectMemberDecisionCandidate,
  type ProjectMemberDecisionContext,
  type ProjectMemberDecisionResult
} from '#shared/project/member-selection/project-member-decision'
import type { Project } from '#shared/project/project-types'
import { mergeCommandEnvironment } from '#shared/shell/launch/command-environment'
import { overlayEnvironmentVariables } from '#shared/shell/launch/environment-overlay'
import { getCommitMessageAgentSpec } from '#shared/source-control/ai/generation/commit-message-agent-spec'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { acpLaunchSpecFor } from '../agent-acp/acp-launch-registry'
import { selectAcpHostAccountHome } from '../acp/launch/acp-launch-command'
import type { StructuredAgentSessionAdapter } from '../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import {
  fingerprintLookupEnv,
  resolveSidecarCandidates,
  resolveSidecarCliEnv,
  resolveSidecarCliModel,
  resolveSidecarHostBaseEnv,
  resolveSidecarLowEffort,
  type CandidatePredictor
} from '../native-chat/prompt-suggestions/prompt-suggestion-sidecar-cli-env'
import { inheritWindowsDiscoveryPath } from '../pty/environment/windows-app-path'
import { runGenerationRequest } from '../text-generation/agent-generation-request'
import type { CommitMessageAgentEnvironmentResolvers } from '../text-generation/execution/commit-message-agent-environment'
import { managedGenerationBinary } from '../text-generation/execution/managed-generation-binary'
import {
  findSourceControlAgentBinary,
  spawnSourceControlAgent
} from '../text-generation/execution/source-control-agent-launch'
import { cancelLocalGeneration } from '../text-generation/execution/source-control-generation-lanes'
import { tryGeminiDecisionModel } from './gemini-member-decision'

const MISSING_BINARY_TTL_MS = 60_000
const AUTO_FAILURE_THRESHOLD = 2
const AUTO_FAILURE_COOLDOWN_MS = 2 * 60_000
const SUGGEST_MEMBERS_DEADLINE_MS = 10_000

const missingBinaryCache = new Map<string, number>()
const autoPredictorBreakers = new Map<string, { failures: number; openUntil: number }>()

type SuggestProjectMembersParams = {
  projectId: string
  requiredMemberId?: string
  candidateMemberIds?: readonly string[]
  prompt?: string
  workspaceName?: string
  branchName?: string
  note?: string
  workItemTitle?: string
  workItemSummary?: string
}

type SuggestProjectMembersDeps = {
  listProjects: () => readonly Project[]
  getSettings?: () => Partial<GlobalSettings> | undefined
  getAgentEnvResolvers?: () => CommitMessageAgentEnvironmentResolvers | undefined
  getStateDirectory?: () => string
  ensureChatHost?: () => Promise<void>
  generateNativeText?: StructuredAgentSessionAdapter['generateText']
  readGeminiApiKey?: () => Promise<string | null>
  fetchDecision?: (url: string, init?: RequestInit) => Promise<Response>
  requestTimeoutMs?: number
  runPredictor?: (
    candidate: CandidatePredictor,
    prompt: string,
    signal?: AbortSignal
  ) => Promise<PredictorAttemptOutcome>
}

type PredictorAttemptOutcome =
  | { kind: 'ok'; output: string; model?: string }
  | { kind: 'unavailable' }
  | { kind: 'failed' }
  | { kind: 'cancelled' }

function isBreakerOpen(key: string): boolean {
  const breaker = autoPredictorBreakers.get(key)
  return Boolean(breaker && breaker.openUntil > Date.now())
}

function recordAutoFailure(key: string): void {
  const now = Date.now()
  const prev = autoPredictorBreakers.get(key)
  const failures =
    prev && prev.openUntil > 0 && prev.openUntil <= now ? 1 : (prev?.failures ?? 0) + 1
  autoPredictorBreakers.set(key, {
    failures,
    openUntil: failures >= AUTO_FAILURE_THRESHOLD ? now + AUTO_FAILURE_COOLDOWN_MS : 0
  })
}

function buildCandidates(
  project: Project,
  candidateMemberIds: readonly string[] | undefined,
  requiredMemberId: string | undefined
): ProjectMemberDecisionCandidate[] {
  const gitMembers = (project.members ?? []).filter((member) => member.kind === 'git')
  const allowed = candidateMemberIds?.length ? new Set(candidateMemberIds) : null
  const filtered = allowed ? gitMembers.filter((member) => allowed.has(member.id)) : gitMembers
  return filtered.map((member) => ({
    id: member.id,
    displayName: member.displayName,
    ...(member.relativePath ? { relativePath: member.relativePath } : {}),
    ...(member.description ? { description: member.description } : {}),
    ...(member.id === requiredMemberId ? { isRequired: true } : {})
  }))
}

async function resolveNativeAccountHome(
  agentId: 'antigravity' | 'grok',
  settings: Partial<GlobalSettings> | undefined,
  stateDirectory: string
) {
  const spec = acpLaunchSpecFor(agentId)
  if (!spec) {
    return null
  }
  if (!spec.hostBackend) {
    return spec.account.resolve({ launchEnv: process.env, stateDirectory })
  }
  const env = overlayEnvironmentVariables(
    process.env,
    settings?.agentDefaultEnv?.[agentId],
    process.platform
  )
  const hostEnv = Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)
  )
  const host = await selectAcpHostAccountHome(spec, hostEnv, stateDirectory, settings ?? {}).catch(
    () => null
  )
  return host ?? spec.account.resolve({ launchEnv: hostEnv, stateDirectory })
}

async function runNativeDecisionCandidate(
  agentId: 'antigravity' | 'grok',
  candidate: CandidatePredictor,
  prompt: string,
  settings: Partial<GlobalSettings> | undefined,
  deps: SuggestProjectMembersDeps,
  signal?: AbortSignal
): Promise<PredictorAttemptOutcome> {
  if (!deps.generateNativeText) {
    return { kind: 'unavailable' }
  }
  const stateDirectory = deps.getStateDirectory?.()
  if (!stateDirectory) {
    return { kind: 'unavailable' }
  }
  try {
    await deps.ensureChatHost?.()
  } catch {
    return { kind: 'unavailable' }
  }
  if (signal?.aborted) {
    return { kind: 'cancelled' }
  }
  const accountResolve = resolveNativeAccountHome(agentId, settings, stateDirectory)
  const accountHome = await (
    signal ? waitForPromiseWithSignal(accountResolve, signal) : accountResolve
  ).catch(() => null)
  if (signal?.aborted) {
    return { kind: 'cancelled' }
  }
  if (!accountHome) {
    return { kind: 'unavailable' }
  }
  const output = await deps
    .generateNativeText({
      agent: agentId,
      accountHome,
      prompt,
      purpose: 'member-selection',
      ...(candidate.model ? { model: candidate.model } : {}),
      signal,
      shouldExecute: () => !signal?.aborted
    })
    .catch(() => null)
  if (signal?.aborted) {
    return { kind: 'cancelled' }
  }
  if (output === null) {
    return { kind: 'failed' }
  }
  return {
    kind: 'ok',
    output,
    ...(candidate.model ? { model: candidate.model } : {})
  }
}

async function runCliDecisionCandidate(
  candidate: CandidatePredictor,
  prompt: string,
  settings: Partial<GlobalSettings> | undefined,
  agentEnvResolvers: CommitMessageAgentEnvironmentResolvers | undefined,
  signal?: AbortSignal
): Promise<PredictorAttemptOutcome> {
  const { agentId } = candidate
  const spec = getCommitMessageAgentSpec(agentId)
  if (!spec) {
    return { kind: 'unavailable' }
  }
  const binaryOverride = settings?.agentCmdOverrides?.[agentId]?.trim() || undefined
  const hostBase = await resolveSidecarHostBaseEnv(agentEnvResolvers, undefined, signal)
  if (signal?.aborted) {
    return { kind: 'cancelled' }
  }
  const planned = planAgentBinary(
    spec.binary,
    binaryOverride,
    process.platform === 'win32' ? 'literal' : 'escape'
  )
  if (!planned.ok) {
    return { kind: 'unavailable' }
  }
  const baseEnv = hostBase ?? process.env
  const lookupEnv = mergeCommandEnvironment(baseEnv, planned.env, process.platform) ?? baseEnv
  if (lookupEnv !== baseEnv) {
    inheritWindowsDiscoveryPath(baseEnv, lookupEnv)
  }
  const cacheKey = `${agentId}\0${planned.binary}\0${fingerprintLookupEnv(lookupEnv)}`
  const missingUntil = missingBinaryCache.get(cacheKey)
  if (missingUntil && missingUntil > Date.now()) {
    return { kind: 'unavailable' }
  }
  const lookupCwd = tmpdir()
  const found =
    (await findSourceControlAgentBinary({
      binary: planned.binary,
      cwd: lookupCwd,
      env: lookupEnv,
      useCwdForNative: false,
      signal
    }).catch(() => null)) ??
    (!binaryOverride
      ? await managedGenerationBinary(
          agentId,
          { binary: planned.binary, ...(planned.env ? { env: planned.env } : {}) },
          { kind: 'local', cwd: lookupCwd, ...(hostBase ? { env: hostBase } : {}) },
          false,
          signal
        ).catch(() => null)
      : null)
  if (signal?.aborted) {
    return { kind: 'cancelled' }
  }
  if (!found) {
    missingBinaryCache.set(cacheKey, Date.now() + MISSING_BINARY_TTL_MS)
    return { kind: 'unavailable' }
  }
  missingBinaryCache.delete(cacheKey)

  const model = resolveSidecarCliModel(agentId, candidate.model, settings ?? {})
  if (!model) {
    return { kind: 'unavailable' }
  }
  const preparedEnv = await resolveSidecarCliEnv(
    agentId,
    hostBase,
    agentEnvResolvers,
    undefined,
    signal
  )
  if (signal?.aborted) {
    return { kind: 'cancelled' }
  }
  if (!preparedEnv.ok) {
    return { kind: 'failed' }
  }
  const thinkingLevel = resolveSidecarLowEffort(agentId, model)
  const laneId = `member-selection:${randomUUID()}`
  const cancelOnAbort = (): void => {
    cancelLocalGeneration('member-selection', lookupCwd, laneId)
  }
  signal?.addEventListener('abort', cancelOnAbort, { once: true })
  try {
    const result = await runGenerationRequest({
      params: {
        agentId,
        model,
        ...(thinkingLevel ? { thinkingLevel } : {}),
        ...(binaryOverride ? { agentCommandOverride: binaryOverride } : {})
      },
      prompt,
      target: {
        kind: 'local',
        cwd: lookupCwd,
        ...(preparedEnv.env ? { env: preparedEnv.env } : {}),
        laneId
      },
      operation: 'member-selection',
      spawnAgent: spawnSourceControlAgent,
      shouldExecute: () => !signal?.aborted
    })
    if (signal?.aborted || (!result.success && result.canceled)) {
      return { kind: 'cancelled' }
    }
    return result.success ? { kind: 'ok', output: result.rawOutput, model } : { kind: 'failed' }
  } finally {
    signal?.removeEventListener('abort', cancelOnAbort)
  }
}

async function runDecisionCandidate(
  candidate: CandidatePredictor,
  prompt: string,
  settings: Partial<GlobalSettings> | undefined,
  agentEnvResolvers: CommitMessageAgentEnvironmentResolvers | undefined,
  deps: SuggestProjectMembersDeps,
  signal?: AbortSignal
): Promise<PredictorAttemptOutcome> {
  if (deps.runPredictor) {
    return deps.runPredictor(candidate, prompt, signal)
  }
  if (candidate.agentId === 'antigravity' || candidate.agentId === 'grok') {
    return runNativeDecisionCandidate(candidate.agentId, candidate, prompt, settings, deps, signal)
  }
  return runCliDecisionCandidate(candidate, prompt, settings, agentEnvResolvers, signal)
}

function buildDecisionContext(
  project: Project,
  params: SuggestProjectMembersParams
): ProjectMemberDecisionContext {
  const members = buildCandidates(project, params.candidateMemberIds, params.requiredMemberId)
  return {
    projectId: project.id,
    projectName: project.displayName,
    members,
    ...(params.requiredMemberId ? { requiredMemberId: params.requiredMemberId } : {}),
    ...(params.prompt ? { prompt: params.prompt } : {}),
    ...(params.workspaceName ? { workspaceName: params.workspaceName } : {}),
    ...(params.branchName ? { branchName: params.branchName } : {}),
    ...(params.note ? { note: params.note } : {}),
    ...(params.workItemTitle ? { workItemTitle: params.workItemTitle } : {}),
    ...(params.workItemSummary ? { workItemSummary: params.workItemSummary } : {})
  }
}

async function runSidecarDecisionLoop(input: {
  decisionContext: ProjectMemberDecisionContext
  requiredMemberId: string | undefined
  settings: Partial<GlobalSettings> | undefined
  isAuto: boolean
  agentEnvResolvers: CommitMessageAgentEnvironmentResolvers | undefined
  deps: SuggestProjectMembersDeps
  callerSignal: AbortSignal | undefined
  deadlineSignal: AbortSignal
  attemptSignal: AbortSignal
}): Promise<ProjectMemberDecisionResult> {
  const candidates = resolveSidecarCandidates(
    input.settings?.nativeChatPromptSuggestionPredictor,
    input.settings?.disabledTuiAgents
  )
  const prompt = buildProjectMemberDecisionPrompt(input.decisionContext)
  for (const candidate of candidates) {
    input.callerSignal?.throwIfAborted()
    if (input.deadlineSignal.aborted) {
      return { available: false }
    }
    const breakerKey = `local:${candidate.agentId}`
    if (input.isAuto && isBreakerOpen(breakerKey)) {
      continue
    }

    const outcome = await runDecisionCandidate(
      candidate,
      prompt,
      input.settings,
      input.agentEnvResolvers,
      input.deps,
      input.attemptSignal
    )
    input.callerSignal?.throwIfAborted()
    if (input.deadlineSignal.aborted) {
      return { available: false }
    }
    if (outcome.kind === 'cancelled') {
      throw new DOMException('Aborted', 'AbortError')
    }
    if (outcome.kind !== 'ok') {
      if (input.isAuto && outcome.kind === 'failed') {
        recordAutoFailure(breakerKey)
      }
      continue
    }

    const parsed = parseProjectMemberDecisionReply(
      outcome.output,
      input.decisionContext.members,
      input.requiredMemberId
    )
    if (!parsed) {
      if (input.isAuto) {
        recordAutoFailure(breakerKey)
      }
      continue
    }

    autoPredictorBreakers.delete(breakerKey)
    return {
      available: true,
      selectedGitMemberIds: parsed.selectedGitMemberIds,
      agentId: candidate.agentId,
      ...(outcome.model ? { model: outcome.model } : {}),
      ...(parsed.reason ? { reason: parsed.reason } : {})
    }
  }
  return { available: false }
}

export async function suggestProjectMembers(
  deps: SuggestProjectMembersDeps,
  params: SuggestProjectMembersParams,
  signal?: AbortSignal
): Promise<ProjectMemberDecisionResult> {
  signal?.throwIfAborted()
  const project = deps.listProjects().find((entry) => entry.id === params.projectId)
  if (!project) {
    throw new Error('Project not found')
  }
  const decisionContext = buildDecisionContext(project, params)
  if (decisionContext.members.length <= 1 || !hasProjectMemberDecisionTaskSignal(decisionContext)) {
    return { available: false }
  }

  const settings = deps.getSettings?.()
  const predictorConfig = settings?.nativeChatPromptSuggestionPredictor
  const isAuto = predictorConfig?.mode !== 'agent'
  const agentEnvResolvers = deps.getAgentEnvResolvers?.()
  const deadlineSignal = AbortSignal.timeout(deps.requestTimeoutMs ?? SUGGEST_MEMBERS_DEADLINE_MS)
  const attemptSignal = signal ? AbortSignal.any([signal, deadlineSignal]) : deadlineSignal
  const tryGemini =
    (!deps.runPredictor || Boolean(deps.fetchDecision)) &&
    (isAuto || predictorConfig?.agentId === 'antigravity') &&
    isTuiAgentEnabled('antigravity', settings?.disabledTuiAgents) &&
    !isBreakerOpen('local:gemini-decision')

  if (tryGemini) {
    const geminiResult = await tryGeminiDecisionModel({
      context: decisionContext,
      settings,
      agentEnvResolvers,
      readGeminiApiKey: deps.readGeminiApiKey,
      fetchDecision: deps.fetchDecision,
      onFailure: () => recordAutoFailure('local:gemini-decision'),
      onSuccess: () => autoPredictorBreakers.delete('local:gemini-decision'),
      signal: attemptSignal
    })
    signal?.throwIfAborted()
    if (deadlineSignal.aborted) {
      return { available: false }
    }
    if (geminiResult) {
      return geminiResult
    }
  }

  return runSidecarDecisionLoop({
    decisionContext,
    requiredMemberId: params.requiredMemberId,
    settings,
    isAuto,
    agentEnvResolvers,
    deps,
    callerSignal: signal,
    deadlineSignal,
    attemptSignal
  })
}
