import type { CodexProviderInvocationDeps } from './codex-provider-session-rename'
import type { CodexAppliedSettings } from '../catalog/codex-structured-applied-settings'
import type { StructuredAgentSessionChildWorkProducer } from '../../../native-chat/agent-session-wire/observations/structured-agent-session-subagent-rows'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { StructuredAgentSessionAtRestCommands } from '../../../native-chat/agent-session-wire/options/structured-agent-session-at-rest-commands'
import type { AgentSessionAccountKind } from '../../../../shared/agent-session/failures/agent-session-availability'
import type { AgentJournalAnsweredTurnIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import { randomUUID } from 'node:crypto'
import type { AgentJournalDispatchRejection } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import type { openCodexAppServerConnection } from '../../app-server/codex-app-server-connection'
import type { CodexAcquisitionWindow } from '../acquisition/codex-structured-acquisition-window'
import type { CodexBotLaunchOptions } from '../launch/codex-bot-launch-options'
import type { CodexSessionAuthState } from '../launch/codex-auth-retirement'
import type {
  CodexCliFreshnessSnapshot,
  CodexLaunchedCli
} from '../launch/codex-launched-cli-freshness'
import { createCodexAcquisitionAttempt } from '../acquisition/codex-structured-acquisition-lifecycle'
import { AgentSessionStartEndings } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import {
  createCodexTurnOpenWaits,
  type CodexTurnOpenWaits
} from '../turns/codex-structured-turn-open-wait'
import type { CodexDispatchEchoes } from '../turns/codex-structured-dispatch-echo'
import type { AgentChildWorkEvidence } from '../../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import type { CodexBackgroundTaskTracker } from '../background-work/codex-background-task-tracker'
import type { CodexSkillReport } from '../catalog/codex-structured-skill-report'
import type { CodexJournalTranslator } from '../journal/codex-structured-journal-contracts'
import type { StructuredAgentSessionLifecycleEvent } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { CodexStructuredPermissionPolicy } from '../../../../shared/agent-launch/permissions/codex-permission-policy'
import type { StructuredLaunchRequest } from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import type { AgentModelCatalogStore } from '../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import type { CodexSessionCatalogAccess } from '../catalog/codex-session-catalog-access'
import type { StructuredAgentSessionProviderOpen } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-provider-open-contract'
import type { NativeChatVisualsLaunch } from '../../../native-chat/conversation-files/native-chat-visuals-delivery'
import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { CodexSandboxPolicy } from '../launch/codex-structured-sandbox-policy'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'

export type CodexStructuredLaunch = CodexBotLaunchOptions & {
  prefixArgs?: readonly string[]
  command: string
  args: string[]
  cwd: string
  codexHome: string | null
  resumeThreadId: string | null
  /** Codex thread IDs in the active conversation lineage before this start. */
  priorThreadIds?: readonly string[]
  /** The chat must stay on its saved thread: a rewind of it is not settled, or the handle chain has
   *  no room for a copy. */
  copyBlocked?: boolean
  /** Replace an unsaved thread created by this session; never supersede a proven resume. */
  supersedeIfUnsaved?: boolean
  permissionPolicy?: CodexStructuredPermissionPolicy
  /** Open on the chosen model to avoid a first-turn switch. */
  model?: string
  /** Sealed child environment; envToDelete removes inherited keys. */
  env?: Record<string, string>
  envToDelete?: readonly string[]
  /** Command values that must survive the user's shell environment policy. */
  commandEnv?: Record<string, string>
  visuals?: NativeChatVisualsLaunch
  /** What this launch's `codex --version` reported, when it could be read. */
  codexVersion?: string
  /** Launched through the user's Command setting rather than the stock CLI. */
  customCommand?: boolean
  /** Carries grants that end with this app (a bot's tool-relay token), so it can't outlive it. */
  appBoundGrants?: true
  /** Thread should open with Codex async compaction enabled. */
  backgroundCompaction?: true
}

/** Boundaries, and the error frame a person's Stop judges against its turn's end, retain host
 *  receipt time through buffering and retries. */
export const CODEX_RECEIPT_TIMED_METHODS: ReadonlySet<string> = new Set([
  'turn/started',
  'turn/completed',
  'item/started',
  'item/completed',
  'error'
])

export type CodexStructuredSessionEvent =
  | {
      type: 'notification'
      sessionId: string
      threadId: string
      method: string
      params: unknown
      helperSnapshot?: true | 'capture' | 'recover' | 'running'
      helperRevision?: number
      /** Original host receipt time for CODEX_RECEIPT_TIMED_METHODS boundaries. */
      observedAt?: number
      /** Latest dispatch sequence when this turn or item notification was first received. */
      dispatchSequenceAtReceipt?: number
    }
  | { type: 'server-request'; sessionId: string; threadId: string; method: string; params: unknown }
  | { type: 'provider-frame'; sessionId: string; threadId: string; kind: string; payload: unknown }
  | {
      type: 'prompt'
      sessionId: string
      threadId: string
      method: string
      params: unknown
      codexItemId: string
      promptKey: string
    }
  | StructuredAgentSessionLifecycleEvent
  /** Translator-only compatibility for callers that do not participate in host recovery. */
  | { type: 'ended'; sessionId: string; reason: string; observedAt?: number }

export type CodexStructuredSessionAdapterDeps = {
  providerInvocation?: CodexProviderInvocationDeps
  resolveAccountKind?: (home: string) => AgentSessionAccountKind | undefined
  atRestCommands?: StructuredAgentSessionAtRestCommands
  resolveLaunch: (input: StructuredLaunchRequest) => Promise<CodexStructuredLaunch>
  onEvent?: (event: CodexStructuredSessionEvent) => void
  logger?: StructuredAgentSessionLogger
  /** Delivered after journal admission; producer is the reporting child's sink. */
  onChildWorkEvidence?: (
    sessionId: string,
    evidence: AgentChildWorkEvidence[],
    producer?: StructuredAgentSessionChildWorkProducer
  ) => void
  /** The provider's exact receipt or explicit refusal for a send admitted earlier. */
  onDispatchSettledLate?: (
    input: { sessionId: string; clientMessageId: string } & (
      | {
          providerIdentity: AgentJournalItemIdentity
          /** The running turn it joined, which another send opened. */
          answeredInTurn?: AgentJournalAnsweredTurnIdentity
        }
      | ({
          state: 'rejected'
          answeredInTurn?: AgentJournalAnsweredTurnIdentity
        } & AgentJournalDispatchRejection)
    )
  ) => void | Promise<void>
  /** The sends Codex holds (`CodexDispatchEchoes.heldSends`) changed with no journal row. */
  onHeldSendsChanged?: (input: { sessionId: string }) => void
  openConnection?: typeof openCodexAppServerConnection
  /** Read per start: true leases a thread on a shared, capped app-server. */
  sharedServers?: () => boolean
  /** This desktop's current Codex selection is the real System Default, read without side effects. */
  systemDefaultHomeSelected?: () => boolean
  readProcessStartTime?: (pid: number) => Promise<number | null>
  mintLinkId?: () => string
  mintAcquisitionGeneration?: () => string
  now?: () => number
  requestTimeoutMs?: number
  /** Host model catalog; sessions write their listings through and read back. */
  modelCatalog?: AgentModelCatalogStore
  readModelCatalog?: (
    sessionId: string,
    verifiedOnly?: boolean
  ) => ReturnType<AgentModelCatalogStore['get']>
  demandModelCatalog?: (sessionId: string, legacy?: boolean) => Promise<unknown>
  /** The host's Suggested prompts setting; off means no `thread/sample` requests. */
  promptSuggestions?: () => boolean
  /** The host's Background compaction setting; changes retire an idle thread before the next turn. */
  backgroundCompaction?: () => boolean
}

export type CodexSession = Pick<CodexBotLaunchOptions, 'readOnly' | 'ephemeral'> & {
  events?: StructuredAgentSessionEventSink
  account?: AgentSessionAccountKind
  /** CODEX_HOME this app-server launched under. */
  codexHome?: string | null
  /** Auth retirement epoch and status captured when this child launched. */
  auth?: CodexSessionAuthState
  /** CLI binary/version identity captured at launch for upgrade detection. */
  launchedCli?: CodexLaunchedCli
  /** Whether this thread was opened with async compaction; absent on reattached kept threads. */
  backgroundCompactionApplied?: boolean
  connection: CodexAppServerConnection
  ended: boolean
  /** First observed child exit survives rejected settlement admission. */
  exitObservedAt?: number
  /** Preserve the initiating close's cause and reason through later exit reports. */
  orcaClose?: { requested: boolean; reason: Error }
  fence: number
  acquisitionGeneration: string
  threadId: string
  modelProvider?: string
  /** Confirmed only when the built-in `openai` provider uses OpenAI's own endpoint. */
  modelProviderDefaultEndpoint?: boolean
  historyMode?: 'legacy' | 'paginated'
  /** Provider facts from this acquisition, not another copy of the chat's selected mode. */
  permissions?: {
    acquiredMode: AgentChatPermissionChoice
    appliedMode?: AgentChatPermissionChoice
    acquiredSandbox?: CodexSandboxPolicy
    launchSandboxIntact: boolean
    cwd: string
    visualsFolder?: string
    preparedMode?: AgentChatPermissionChoice
    preparedAuto?: CodexSandboxPolicy
  }
  /** Wire-observed open primary turns; rewind and untargeted Stop use these before journal admission. */
  activeTurnIds?: Set<string>
  /** Interrupt-acknowledged turns cannot accept steers while awaiting turn/completed. */
  abortedTurnIds?: Set<string>
  /** The open turn's latest item is the model's answer, which a steer would cut off. */
  writingAnswer?: boolean
  /** When its latest sleep ends, or ended. */
  sleepingUntil?: number
  /** Codex's last goal report said it keeps working on the goal by itself. */
  goalActive?: boolean
  /** The latest turn, when the goal opened it rather than a send. */
  goalTurnId?: string
  turnOpenWaits: CodexTurnOpenWaits
  dispatchPending?: boolean
  prompts: CodexAcquisitionWindow['prompts']
  options: Map<string, string>
  /** Startup reports and accepted fresh-turn policies describe this child, never saved intent. */
  reportedOptions: {
    reportedPermissionMode?: string | null
    model?: string
    effort?: string
    serviceTier?: string | null
    serviceTierKnown?: true
  }
  /** The configured personality and tier a reset returns to, read before the first override. */
  nativeDefaults?: { personality?: string; serviceTier?: string }
  /** Acquisition facts overlaid by controls actually sent, independently of reports or saved picks. */
  appliedTurnOptions?: Readonly<Record<string, string>>
  /** Saved/start input choices before protocol shaping; later catalogs cannot change eligibility. */
  appliedTurnInputOptions?: Readonly<Record<string, string>>
  appliedSettings?: CodexAppliedSettings
  /** Optional for adapters without a host catalog store. */
  catalogAccess?: CodexSessionCatalogAccess
  dispatchEchoes: CodexDispatchEchoes
  translator: CodexJournalTranslator | null
  /** Ephemeral compatibility roster; durable child records own runtime state. */
  backgroundTasks: CodexBackgroundTaskTracker
  skillReport?: CodexSkillReport
  /** Deletes the copy this session opened on, unless the host already started saving it. */
  discardCopy?: () => Promise<void>
  unbindReadingControl?: () => void
  /** Terminates this exact child as an unexpected death and enters host recovery. */
  forceCloseUnexpected?: (reason: Error) => Promise<boolean>
}

export function mintCodexAcquisitionGeneration(deps: CodexStructuredSessionAdapterDeps): string {
  return deps.mintAcquisitionGeneration?.() ?? randomUUID()
}

export function codexSessionLifecycle(
  fence: number,
  acquisitionGeneration: string,
  auth?: CodexSessionAuthState
): Pick<CodexSession, 'ended' | 'fence' | 'acquisitionGeneration' | 'turnOpenWaits' | 'auth'> {
  return {
    ended: false,
    fence,
    acquisitionGeneration,
    turnOpenWaits: createCodexTurnOpenWaits(),
    ...(auth ? { auth } : {})
  }
}

export function assertCodexConnectionOpen(
  connection: Pick<CodexAppServerConnection, 'closed'>,
  sessionId: string
): void {
  if (connection.closed) {
    throw new Error(`codex app-server for session ${sessionId} exited while being acquired`)
  }
}

export function requireLiveCodexSession(
  sessions: Map<string, CodexSession>,
  sessionId: string
): CodexSession {
  const session = sessions.get(sessionId)
  if (!session || session.ended) {
    throw new Error(`no live codex app-server for session ${sessionId}`)
  }
  return session
}

export type CodexAcquisitionAttempt = {
  window: CodexAcquisitionWindow
  readonly freshness: CodexCliFreshnessSnapshot
  auth?: CodexSessionAuthState
  acquisitionGeneration?: string
  /** The thread this start continues, known to other chats' starts from its first step. */
  resumeThreadId?: string | null
  /** Another chat's start found this one on the same thread, so neither may copy it. */
  threadContested?: true
  /** Deletes the copy this start made and hasn't handed over yet. */
  discardFork?: () => Promise<void>
  open?: StructuredAgentSessionProviderOpen
  dispose?: () => void
  cancelled: boolean
  requestedClose?: boolean
  exitProven: boolean
  exitError?: Error
  historyCatchUp?: AbortController
  finished: Promise<void>
  finish: () => void
}

export class CodexAcquisitionRegistry {
  private readonly attempts = new Map<string, CodexAcquisitionAttempt>()
  /** Children that ended on their own before they were ready answer for it, open included. */
  readonly endings = new AgentSessionStartEndings()
  private closing = false

  get size(): number {
    return this.attempts.size
  }

  start(sessionId: string): {
    previousAttempt: CodexAcquisitionAttempt | undefined
    attempt: CodexAcquisitionAttempt
  } {
    if (this.closing) {
      throw new Error('codex structured session adapter is closing')
    }
    const previousAttempt = this.attempts.get(sessionId)
    previousAttempt?.historyCatchUp?.abort()
    const attempt = createCodexAcquisitionAttempt()
    this.attempts.set(sessionId, attempt)
    return { previousAttempt, attempt }
  }

  assertCurrent(sessionId: string, attempt: CodexAcquisitionAttempt): void {
    if (this.closing || attempt.cancelled || this.attempts.get(sessionId) !== attempt) {
      throw new Error(`codex session ${sessionId} was superseded while being acquired`)
    }
  }

  get(sessionId: string): CodexAcquisitionAttempt | undefined {
    return this.attempts.get(sessionId)
  }

  /** Two chats starting on one thread both learn of it, whichever registers first. */
  setThread(attempt: CodexAcquisitionAttempt, threadId: string | null): void {
    attempt.resumeThreadId = threadId
    for (const other of this.othersOn(threadId, attempt)) {
      other.threadContested = true
      attempt.threadContested = true
    }
  }

  holdsThread(threadId: string, except: CodexAcquisitionAttempt): boolean {
    return except.threadContested === true || this.othersOn(threadId, except).length > 0
  }

  /** A stopped start still counts until its server is proven gone. */
  private othersOn(threadId: string | null, except: CodexAcquisitionAttempt) {
    return threadId === null
      ? []
      : [...this.attempts.values()].filter(
          (other) => other !== except && !other.exitProven && other.resumeThreadId === threadId
        )
  }

  deleteIfCurrent(sessionId: string, attempt: CodexAcquisitionAttempt): void {
    if (this.attempts.get(sessionId) === attempt) {
      attempt.historyCatchUp?.abort()
      this.attempts.delete(sessionId)
    }
  }

  restoreIfCurrent(
    sessionId: string,
    replacement: CodexAcquisitionAttempt,
    previous: CodexAcquisitionAttempt
  ): void {
    if (this.attempts.get(sessionId) === replacement) {
      replacement.historyCatchUp?.abort()
      this.attempts.set(sessionId, previous)
    }
  }

  async closeFailedAttempt(sessionId: string, attempt: CodexAcquisitionAttempt): Promise<boolean> {
    const stopped = (await attempt.window.connection?.close()) ?? true
    if (stopped) {
      attempt.exitProven = true
      this.deleteIfCurrent(sessionId, attempt)
    }
    return stopped
  }

  sessionIds(): IterableIterator<string> {
    return this.attempts.keys()
  }

  close(): void {
    for (const attempt of this.attempts.values()) {
      attempt.historyCatchUp?.abort()
    }
    this.closing = true
    this.endings.clear()
  }
}

export { cancelCodexAcquisitionAttempt } from '../acquisition/codex-structured-acquisition-lifecycle'
