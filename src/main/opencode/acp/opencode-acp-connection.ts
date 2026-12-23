import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import type { ProviderProcessSpawner } from '../../provider-process/provider-process-spawn'
import { isRecord } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import {
  AcpAgentConnection,
  type AcpAgentConnectionOptions
} from '../../acp/process/acp-agent-connection'
import {
  AcpAgentError,
  AcpAuthRequiredError,
  AcpSignInPromptError
} from '../../acp/transport/acp-errors'
import type {
  AcpSessionStarted,
  AcpSessionStartOptions
} from '../../acp/protocol/acp-session-setup'
import type { PromptRequest } from '../../acp/generated/acp-protocol.generated'
import {
  readOpenCodeChildFactsFromWorker,
  readOpenCodePromptFailure
} from '../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import type { OpenCodePromptFailure } from '../../foreign-sqlite-readers/opencode-prompt-failure-result'
import {
  resolveProviderChildEnv,
  type ProviderProcessLaunch
} from '../../provider-process/provider-process-launch'
import { resolveOpenCodeDatabasePath } from '../accounts/opencode-data-directory'
import {
  OPENCODE_CHILD_FACTS_METHOD,
  openCodeChildToDescribe
} from '../../acp/acp-dialects/opencode-child-sessions'

const ACCESS_REFUSALS = new Set(['FreeTierError', 'RegionError'])

// OpenCode files any 401 as provider.auth, including a relay's billing refusal (#62948).
const PROVIDER_AUTH_QUOTA_REFUSAL = /\bpre-consume quota failed\b/i

export function nativePromptError(
  failure: OpenCodePromptFailure,
  original: AcpAgentError
): AcpAgentError {
  const access =
    failure.type === 'provider.auth' &&
    failure.status === 403 &&
    ACCESS_REFUSALS.has(failure.responseType ?? '')
  const quotaRefusal =
    !access && failure.type === 'provider.auth' && PROVIDER_AUTH_QUOTA_REFUSAL.test(failure.message)
  const errorName = access ? 'provider.access' : quotaRefusal ? 'provider.error' : failure.type
  const message = (access ? failure.responseMessage : undefined) ?? failure.message
  const data = {
    ...(isRecord(original.data) ? original.data : {}),
    details: message,
    errorName,
    ...(quotaRefusal ? { service: 'session' } : {}),
    ...(failure.status === undefined ? {} : { status: failure.status }),
    ...(failure.resetsAt === undefined ? {} : { resetsAt: failure.resetsAt })
  }
  return !access &&
    !quotaRefusal &&
    (failure.status === 401 || ['provider.auth', 'provider.authentication'].includes(errorName))
    ? new AcpAuthRequiredError(
        message,
        data,
        original instanceof AcpAuthRequiredError ? original.authMethods : undefined
      )
    : new AcpAgentError(-32603, message, data)
}

export function createOpenCodeAcpConnection(
  launch: ProviderProcessLaunch,
  options: AcpAgentConnectionOptions = {},
  spawnImpl: ProviderProcessSpawner = spawnProcess,
  readFailure: typeof readOpenCodePromptFailure = readOpenCodePromptFailure,
  readChildFacts: typeof readOpenCodeChildFactsFromWorker = readOpenCodeChildFactsFromWorker
): AcpAgentConnection {
  return new OpenCodeAcpConnection(launch, options, spawnImpl, readFailure, readChildFacts)
}

class OpenCodeAcpConnection extends AcpAgentConnection {
  private readonly dbPath: string | null
  private providerSessionId: string | undefined
  private lastRecoveredInput: string | undefined
  private prompting = false
  /** Child session id to the root session that reported it. */
  private readonly childrenToDescribe = new Map<string, string>()
  private readonly retriedChildren = new Set<string>()
  private describingChildren = false

  constructor(
    launch: ProviderProcessLaunch,
    options: AcpAgentConnectionOptions,
    spawnImpl: ProviderProcessSpawner,
    private readonly readFailure: typeof readOpenCodePromptFailure,
    private readonly readChildFacts: typeof readOpenCodeChildFactsFromWorker
  ) {
    const env = resolveProviderChildEnv(launch, process.env)
    const home = (process.platform === 'win32' ? env.USERPROFILE : env.HOME) || homedir()
    const selected = resolveOpenCodeDatabasePath(env, home)
    const dbPath = selected === null ? null : resolve(launch.cwd ?? process.cwd(), selected)
    super(launch, options, spawnImpl)
    this.dbPath = dbPath
    // A Stop can be answered with no child frame, and the child still needs its final totals.
    const closeSession = this.closeSession
    this.closeSession = async (sessionId, timeoutMs) => {
      const reply = await closeSession(sessionId, timeoutMs)
      if (this.providerSessionId) {
        this.queueChild(sessionId, this.providerSessionId)
      }
      return reply
    }
  }

  // Not `observeChildSessions`: that seam is fed `session/update` only, and these are extensions.
  protected override handleNotification(method: string, params: unknown): void {
    super.handleNotification(method, params)
    // The base constructor can bind this before the fields below exist; only a child frame reaches them.
    const child = openCodeChildToDescribe(method, params)
    if (child) {
      this.queueChild(child.childSessionId, child.rootSessionId)
    }
  }

  private queueChild(childSessionId: string, rootSessionId: string): void {
    this.childrenToDescribe.set(childSessionId, rootSessionId)
    if (!this.describingChildren) {
      void this.describeChildren()
    }
  }

  /** One read at a time: children that move on during it share the next. */
  private async describeChildren(): Promise<void> {
    this.describingChildren = true
    try {
      while (this.childrenToDescribe.size > 0) {
        const batch = new Map(this.childrenToDescribe)
        this.childrenToDescribe.clear()
        if (!this.dbPath || this.closed) {
          return
        }
        try {
          const found = await this.readChildFacts({
            dbPath: this.dbPath,
            sessionIds: [...batch.keys()]
          })
          if (this.closed) {
            return
          }
          for (const childSessionId of batch.keys()) {
            this.retriedChildren.delete(childSessionId)
          }
          for (const { sessionId, ...facts } of found) {
            super.handleNotification(OPENCODE_CHILD_FACTS_METHOD, {
              rootSessionId: batch.get(sessionId),
              childSessionId: sessionId,
              ...facts
            })
          }
        } catch {
          // Best effort, but a finished child sends no frame to ask again: retry each child once.
          for (const [childSessionId, rootSessionId] of batch) {
            if (!this.retriedChildren.delete(childSessionId)) {
              this.retriedChildren.add(childSessionId)
              this.childrenToDescribe.set(childSessionId, rootSessionId)
            }
          }
        }
      }
    } finally {
      this.describingChildren = false
    }
  }

  override async start(
    options: AcpSessionStartOptions,
    received?: (started: AcpSessionStarted) => void
  ) {
    const started = await super.start(options, received)
    this.providerSessionId = started.sessionId
    return started
  }

  override async prompt(prompt: PromptRequest['prompt'], meta?: PromptRequest['_meta']) {
    if (this.prompting) {
      throw new Error('ACP prompt already in progress')
    }
    this.prompting = true
    try {
      return await this.withNativeFailure(() => super.prompt(prompt, meta))
    } finally {
      this.prompting = false
    }
  }

  /** A kept agent's earlier prompt, sent before this app started, fails as one sent here would. */
  earlierPrompt(sentAt?: number) {
    const { kept } = this
    return kept ? this.withNativeFailure(() => kept.earlierPrompt(), sentAt) : undefined
  }

  private async withNativeFailure<T>(answered: () => Promise<T>, sentAt?: number): Promise<T> {
    const startedAt = sentAt ?? Date.now()
    try {
      return await answered()
    } catch (error) {
      if (
        !(error instanceof AcpAgentError) ||
        error instanceof AcpSignInPromptError ||
        ![-32000, -32603].includes(error.code) ||
        !this.dbPath ||
        !this.providerSessionId ||
        this.closed
      ) {
        throw error
      }
      const failedAt = Date.now()
      let failure: OpenCodePromptFailure | null = null
      try {
        failure = (
          await this.readFailure({
            dbPath: this.dbPath,
            sessionId: this.providerSessionId,
            startedAt,
            failedAt
          })
        ).failure
      } catch {
        // Native history is best effort; never hide the ACP failure when it cannot be read.
      }
      // An exit while reading ends the connection even while its output still drains.
      if (!failure || this.closed || this.exited || failure.inputId === this.lastRecoveredInput) {
        throw error
      }
      this.lastRecoveredInput = failure.inputId
      throw nativePromptError(failure, error)
    }
  }
}
