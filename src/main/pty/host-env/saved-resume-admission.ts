import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import {
  normalizeAgentProviderSession,
  type AgentProviderSessionMetadata,
  type SleepingAgentLaunchConfig,
  type SleepingAgentSessionRecord
} from '#shared/agent-session/lifecycle/agent-session-resume'
import { agentProviderSessionsEqual } from '#shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import { conversationAgentOf } from '#shared/agent-session/lifecycle/resume/custom-agent-resume'
import type { RefusedPaneResume } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { expandHomeEnvValue } from '#shared/shell/command-resolution/node-cli-command-resolution'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import type { AgentResumePart } from '../../runtime/agent-session/lifecycle/agent-resume-part'
import type { PaneAgentsPart } from '../../runtime/agent-session/status/pane-agents-part'
import type { AgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store'
import type { ChatTabsPart } from '../../runtime/session-tabs/chat/chat-tabs-part'
import {
  agentSessionLeasePossiblyWriting,
  listStructuredProviderSessionOwnership
} from '../../native-chat/agent-session-wire/host/structured-provider-session-ownership'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { savedResumeRecord } from './saved-resume-record'
import {
  keysMayMatch,
  terminalConversationKey
} from '../../native-chat/conversation-adoption/structured-conversation-key'

export type ResumeSpawnArgs = {
  connectionId?: string | null
  command?: string
  launchAgent?: TuiAgent
  launchConfig?: SleepingAgentLaunchConfig
  launchToken?: unknown
  resumeProviderSession?: AgentProviderSessionMetadata
  /** `saved`: the resume was built from a pane's saved facts, not asked for by the user. */
  resumeOrigin?: unknown
  env?: Record<string, string>
}

type AdmissionStore = Pick<
  AgentSessionRecordStore,
  'listConversations' | 'getVisibleSessionTabIndex'
>

type AdmissionRuntime = {
  parts: {
    host: { openAgentSessionRecordStore(): Promise<AdmissionStore> }
    chats: Pick<ChatTabsPart, 'mayRunInAnotherTerminal'>
  }
}

/** `chat-home`: an automatic restore of a conversation an open chat continues; `chat-writing`:
 *  any start of one a chat may be writing; `unverifiable`: an automatic restore with no records, or
 *  one another terminal may still run. */
export type ResumeSpawnRefusal = {
  sourceRecord?: SleepingAgentSessionRecord
  verdict: 'chat-home' | 'chat-writing' | 'unverifiable'
  refused: RefusedPaneResume
}

export type ResumeSpawnAdmission =
  | { verdict: 'admitted'; refused: RefusedPaneResume; sourceRecord?: SleepingAgentSessionRecord }
  | ResumeSpawnRefusal

/** Saved-home policy only; ordinary terminal starts remain hook-observed. */
export async function admitResumeSpawn(
  runtime: AdmissionRuntime | undefined,
  args: ResumeSpawnArgs,
  wslDistro: string | null,
  /** The restoring pane; without it only chats are checked. */
  paneKey: string | null = null
): Promise<ResumeSpawnAdmission | null> {
  const providerSession = normalizeAgentProviderSession(args.resumeProviderSession)
  const agent = args.launchAgent
  // Native chats run only natively, so a remote or WSL conversation is never a chat's.
  if (
    args.resumeOrigin !== 'saved' ||
    !providerSession ||
    !agent ||
    args.connectionId ||
    wslDistro !== null
  ) {
    return null
  }
  if (!runtime) {
    return { verdict: 'unverifiable', refused: { agent, providerSession } }
  }
  return judgeResumes(runtime, [{ agent, providerSession }], paneKey)
}

/** A reattach that found its session gone returns a fresh shell its window then resumes from the
 *  pane's saved facts; this decides that resume before the window can deliver it. */
export async function admitColdRestoreReattach(
  runtime:
    | (AdmissionRuntime & {
        parts: { agents: Pick<PaneAgentsPart, 'getAgentProviderSessionRows'> }
      })
    | undefined,
  result: { coldRestore?: unknown; isReattach?: boolean },
  pane: { paneKey: string | null; saved: SleepingAgentSessionRecord | undefined },
  wslDistro: string | null
): Promise<ResumeSpawnAdmission | null> {
  const { paneKey, saved } = pane
  if (!runtime || !result.coldRestore || result.isReattach || !paneKey || wslDistro !== null) {
    return null
  }
  const resumes = [
    ...runtime.parts.agents
      .getAgentProviderSessionRows()
      .flatMap((row) =>
        row.paneKey === paneKey &&
        row.state !== 'done' &&
        !row.structuredHost &&
        !row.connectionId &&
        row.agentType &&
        row.providerSession
          ? [{ agent: conversationAgentOf(row.agentType), providerSession: row.providerSession }]
          : []
      ),
    ...(saved && !saved.connectionId
      ? [{ agent: saved.agent, providerSession: saved.providerSession }]
      : [])
  ]
  const [first] = resumes
  return first ? judgeResumes(runtime, [first], paneKey) : null
}

async function judgeResumes(
  runtime: AdmissionRuntime,
  resumes: readonly [RefusedPaneResume, ...RefusedPaneResume[]],
  paneKey: string | null
): Promise<ResumeSpawnAdmission> {
  if (paneKey && (await runtime.parts.chats.mayRunInAnotherTerminal(resumes[0], paneKey))) {
    return { verdict: 'unverifiable', refused: resumes[0] }
  }
  const keysOf = ({ agent, providerSession }: RefusedPaneResume) =>
    [providerSession.id, providerSession.transcriptPath].flatMap((id) =>
      id?.trim() ? [terminalConversationKey(agent, id)] : []
    )
  let store: AdmissionStore
  try {
    store = await runtime.parts.host.openAgentSessionRecordStore()
  } catch (error) {
    console.warn(
      "[pty] native chat records unreadable; cannot tell whether a resume is a chat's",
      error
    )
    return { verdict: 'unverifiable', refused: resumes[0] }
  }
  const heads = listStructuredProviderSessionOwnership(store.listConversations()).filter(
    (holding) => holding.role === 'head'
  )
  const tabs = store.getVisibleSessionTabIndex()
  for (const refused of resumes) {
    const holders = heads.filter((holding) =>
      keysOf(refused).some((key) => keysMayMatch(holding.key, key))
    )
    if (holders.some(agentSessionLeasePossiblyWriting)) {
      return { verdict: 'chat-writing', refused }
    }
    if (holders.length > 0 && (!tabs || !tabs.present)) {
      return { verdict: 'unverifiable', refused }
    }
    if (tabs && holders.some((holding) => tabs.sessionIds.includes(holding.sessionId))) {
      return { verdict: 'chat-home', refused }
    }
  }
  return { verdict: 'admitted', refused: resumes[0] }
}

const LAUNCH_ENV_KEYS_TO_DROP = new Set([
  'ORCA_AGENT_LAUNCH_TOKEN',
  'ORCA_SEQUENCED_STARTUP_COMMAND',
  'ORCA_SEQUENCED_STARTUP_SCRIPT'
])

/** A refused resume becomes the pane's plain shell: nothing of the agent launch is left to run,
 *  register, or mark the shell as an unattended agent's. */
export function dropAgentLaunch(args: ResumeSpawnArgs, expandHome = !args.connectionId): void {
  const agentEnv = args.launchConfig?.agentEnv ?? {}
  if (args.env) {
    const platform = process.platform
    args.env = Object.fromEntries(
      Object.entries(args.env).filter(([key, value]) => {
        if (LAUNCH_ENV_KEYS_TO_DROP.has(platform === 'win32' ? key.toUpperCase() : key)) {
          return false
        }
        const typed = readEnvironmentVariable(agentEnv, key, platform)
        return (
          typed === undefined ||
          value !== (expandHome ? expandHomeEnvValue(key, typed, platform) : typed)
        )
      })
    )
  }
  delete args.command
  delete args.launchAgent
  delete args.launchConfig
  delete args.launchToken
  delete args.resumeProviderSession
}

export function resumeSpawnRefusal(
  admission: ResumeSpawnAdmission | null
): ResumeSpawnRefusal | null {
  return admission && admission.verdict !== 'admitted' ? admission : null
}

/** Unwinds only the claim whose fresh callback has issued no physical work. */
export class SavedResumeFreshRefusal extends Error {
  constructor(readonly admission: ResumeSpawnRefusal) {
    super('saved_resume_fresh_refused')
  }
}

/** Called only after a refused plain shell exists; uncertain evidence retains its recipe. */
export function forgetRefusedResume(
  paneKey: string | null,
  refusal: ResumeSpawnRefusal | null
): void {
  if (!paneKey || !refusal || refusal.verdict === 'unverifiable') {
    return
  }
  try {
    agentHookServer.forgetRefusedPaneResume(paneKey, refusal.refused)
  } catch (error) {
    // The shell still starts, and the next restore refuses and retries the cleanup.
    console.warn('[pty] could not forget a resume a native chat holds', error)
  }
}

/** Runs only in the fresh branch, after stable/claimed owner adoption has settled. */
export async function chooseSavedResumeFreshLaunch(
  runtime: AdmissionRuntime | undefined,
  args: ResumeSpawnArgs,
  wslDistro: string | null,
  options: ResumeSpawnArgs & { startupCommandDelivery?: unknown; startupIngress?: unknown },
  paneKey: string | null
): Promise<ResumeSpawnAdmission | null> {
  const admission = await admitResumeSpawn(runtime, args, wslDistro, paneKey)
  if (resumeSpawnRefusal(admission)) {
    suppressSavedResumeLaunch(args, options)
  }
  return admission
}

/** A claim joiner uses the same suppression without reclassifying the settled request. */
export function suppressSavedResumeLaunch(
  args: ResumeSpawnArgs,
  options: ResumeSpawnArgs & { startupCommandDelivery?: unknown; startupIngress?: unknown }
): void {
  options.launchConfig = args.launchConfig
  dropAgentLaunch(options)
  delete options.startupCommandDelivery
  delete options.startupIngress
  dropAgentLaunch(args, false)
}

export function savedResumeResult(admission: ResumeSpawnAdmission | null) {
  if (!admission) {
    return {}
  }
  const { agent, providerSession } = admission.refused
  return {
    savedResumeDecision: { agent, providerSession, verdict: admission.verdict },
    ...(admission.verdict !== 'admitted'
      ? {
          agentResumeRefused: admission.verdict,
          agentResumeUnavailable: true as const,
          refusedResume: admission.refused
        }
      : {})
  }
}

/** Capture before spawn; later same-conversation status and saved versions belong to later work. */
export async function captureSavedResumeCleanup(
  agents: Pick<PaneAgentsPart, 'getAgentProviderSessionRows'> | undefined,
  resume: Pick<AgentResumePart, 'readSavedResumeSource'> | undefined,
  store: Parameters<typeof savedResumeRecord>[0],
  paneKey: string | null,
  admission: ResumeSpawnAdmission | null,
  worktreeId?: string
): Promise<void> {
  if (!paneKey || !admission) {
    return
  }
  let candidate = savedResumeRecord(store, paneKey)
  if (resume && worktreeId) {
    try {
      candidate = await resume.readSavedResumeSource(worktreeId, paneKey)
    } catch (error) {
      console.warn('[pty] could not capture saved resume cleanup source', error)
    }
  }
  const saved =
    candidate &&
    candidate.agent === admission.refused.agent &&
    agentProviderSessionsEqual(
      candidate.agent,
      candidate.providerSession,
      admission.refused.providerSession
    )
      ? candidate
      : undefined
  const row = agents
    ?.getAgentProviderSessionRows()
    .find(
      (entry) =>
        entry.paneKey === paneKey &&
        conversationAgentOf(entry.agentType) === admission.refused.agent &&
        agentProviderSessionsEqual(
          entry.agentType,
          entry.providerSession,
          admission.refused.providerSession
        )
    )
  admission.sourceRecord = saved
  admission.refused = {
    ...admission.refused,
    ...(row
      ? {
          expectedStatus: {
            paneKey,
            receivedAt: row.receivedAt,
            stateStartedAt: row.stateStartedAt
          }
        }
      : {}),
    ...(saved
      ? {
          expectedSavedRecord: {
            paneKey,
            capturedAt: saved.capturedAt,
            updatedAt: saved.updatedAt
          }
        }
      : {})
  }
}
