import { randomUUID } from 'node:crypto'
import { isNativeLocalLocation } from '../../shared/execution-host/execution-host'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../shared/agent-session/failures/agent-session-failure-words'
import type {
  AgentSessionExecutionLocation,
  AgentSessionProcessIdentity
} from '../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionProviderHandleLink } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type {
  AgentSessionAcquisition,
  AgentSessionDispatchOutcome,
  StructuredAgentSessionAcquireInput,
  StructuredAgentSessionAdapter
} from '../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import {
  AgentSessionAcquisitionRefusal,
  AgentSessionPromptUnavailableError
} from '../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { StructuredAgentSessionInputNotAdmitted } from '../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import {
  createProviderTimelineAssembler,
  type ProviderTimelineAssembler
} from '../native-chat/agent-session-timeline/provider-timeline-assembler'
import type { ProviderTimelineEvent } from '../native-chat/agent-session-timeline/provider-timeline-event'
import { providerTimelineSink } from '../native-chat/agent-session-timeline/provider-timeline-plan'
import type { StructuredAgentRuntimeAdapter } from '../runtime/agent-session/installation/structured-agent-runtime-registration-types'
import type { StructuredAgentSessionLogger } from '../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { createGeminiAppWindowsHelperClient } from './gemini-app-helper-client'
import {
  GEMINI_APP_AGENT_ID,
  GEMINI_APP_HANDLE_TRANSPORT,
  GEMINI_APP_HELPER_FAILURE_MESSAGE
} from './gemini-app-agent-definition'
import { parseGeminiAppReply } from './gemini-app-reply-parser'
import {
  frameGeminiAppPrompt,
  GeminiAppHelperError,
  type GeminiAppHelperClient
} from './gemini-app-protocol'

const DISPLAY_NAME = 'Gemini App (Windows)'

export type GeminiAppSessionState = {
  phase: 'idle' | 'sent' | 'complete'
  conversation: string | null
  activeTurnId: string | null
}

type GeminiAppOwnedSession = {
  sessionId: string
  fence: number
  acquisitionGeneration: string
  helper: GeminiAppHelperClient
  accountFingerprint: string
  conversation: string
  timeline: ProviderTimelineAssembler
  activeTurnId: string | null
  disposed: boolean
}

type GeminiAppAdapterDeps = {
  hostId: string
  logger: StructuredAgentSessionLogger
  createHelper?: (spawnToken: string) => GeminiAppHelperClient
}

function helperErrorMessage(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : GEMINI_APP_HELPER_FAILURE_MESSAGE
}

function acquisitionRefusalReason(
  error: unknown
):
  | 'runtimeNotInstalled'
  | 'notSignedIn'
  | 'accountSwitchInProgress'
  | 'turnActive'
  | 'providerStartFailed' {
  if (!(error instanceof GeminiAppHelperError)) return 'providerStartFailed'
  switch (error.code) {
    case 'helper_missing':
      return 'runtimeNotInstalled'
    case 'logged_out':
      return 'notSignedIn'
    case 'account_changed':
      return 'accountSwitchInProgress'
    case 'busy':
      return 'turnActive'
    default:
      return 'providerStartFailed'
  }
}

function rejectedOutcome(message: string): AgentSessionDispatchOutcome {
  return {
    state: 'rejected',
    ...agentSessionFailureWords(
      agentSessionFailureFact('providerRejected', {
        detail: providerDiagnostic(message, 'person')
      }),
      { surface: 'rejection', agentName: DISPLAY_NAME }
    )
  }
}

function promptText(
  body: Parameters<StructuredAgentSessionAdapter['dispatch']>[0]['body'],
  prependedContext: Parameters<StructuredAgentSessionAdapter['dispatch']>[0]['prependedContext']
): string {
  if (
    body.role !== 'user' ||
    body.sentAs !== undefined ||
    body.command !== undefined ||
    body.from !== undefined ||
    body.skills?.length ||
    body.quoted?.length
  ) {
    throw new GeminiAppHelperError(
      'invalid_request',
      'Gemini App accepts only an ordinary, direct user text message.'
    )
  }

  let blocks = [...body.blocks]
  if (prependedContext && 'blocks' in prependedContext) {
    if (prependedContext.blocks < 0 || prependedContext.blocks > blocks.length) {
      throw new GeminiAppHelperError('invalid_request', 'Gemini App prompt context was malformed.')
    }
    blocks = blocks.slice(prependedContext.blocks)
  }
  const onlyBlock = blocks[0]
  if (blocks.length !== 1 || !onlyBlock || onlyBlock.type !== 'text') {
    throw new GeminiAppHelperError(
      'invalid_request',
      'Gemini App supports one plain-text prompt at a time.'
    )
  }
  let text = onlyBlock.text
  if (prependedContext && 'textChars' in prependedContext) {
    if (
      prependedContext.textChars < 0 ||
      prependedContext.textChars > text.length
    ) {
      throw new GeminiAppHelperError('invalid_request', 'Gemini App prompt context was malformed.')
    }
    text = text.slice(prependedContext.textChars)
  }
  if (!text.trim() || text.length > 64_000) {
    throw new GeminiAppHelperError(
      'invalid_request',
      'Gemini App prompt must contain 1 to 64,000 UTF-16 code units.'
    )
  }
  return text
}

function applyEvent(
  timeline: ProviderTimelineAssembler,
  event: ProviderTimelineEvent
): void {
  const result = timeline.apply(event)
  if (!result.admission.accepted || result.dropped) {
    throw new Error('Gemini App reply could not be committed to the chat journal.')
  }
}

export function supportsGeminiAppWindowsLocation(
  location: AgentSessionExecutionLocation
): boolean {
  return (
    process.platform === 'win32' &&
    process.type === 'browser' &&
    isNativeLocalLocation(location)
  )
}

export class GeminiAppSessionAdapter implements StructuredAgentRuntimeAdapter {
  private readonly sessions = new Map<string, GeminiAppOwnedSession>()
  private readonly publicSessions = new Map<string, GeminiAppSessionState>()

  constructor(private readonly deps: GeminiAppAdapterDeps) {}

  supportsLocation = (location: AgentSessionExecutionLocation): boolean =>
    supportsGeminiAppWindowsLocation(location)

  async acquire(input: StructuredAgentSessionAcquireInput): Promise<AgentSessionAcquisition> {
    const sessionId = input.identity.sessionId
    if (!input.launch || !supportsGeminiAppWindowsLocation(input.launch.location)) {
      throw new AgentSessionAcquisitionRefusal(
        'Use Gemini App in a local Windows desktop chat.',
        'launchPreparationFailed'
      )
    }
    if (this.sessions.has(sessionId)) {
      throw new AgentSessionAcquisitionRefusal(
        'Gemini App already has a helper for this chat.',
        'launchPreparationFailed'
      )
    }
    const events = input.events
    const sink = events ? providerTimelineSink(events) : null
    if (!events || !sink) {
      throw new AgentSessionAcquisitionRefusal(
        'Gemini App could not open the chat event stream.',
        'launchPreparationFailed'
      )
    }

    const generation = randomUUID()
    let helper: GeminiAppHelperClient | undefined
    try {
      helper = (this.deps.createHelper ?? createGeminiAppWindowsHelperClient)(input.spawnToken)
      const process: AgentSessionProcessIdentity = {
        hostId: this.deps.hostId,
        pid: helper.pid,
        processStartTimeMs: null,
        spawnToken: input.spawnToken
      }
      if (helper.pid <= 0) {
        throw new GeminiAppHelperError('helper_process', 'Gemini App helper did not start.')
      }
      await input.onSpawned?.(process)
      await helper.find({ signal: input.signal })
      const probe = await helper.verify({ sessionId, signal: input.signal })
      if (probe.busy || probe.approvalPending || probe.loggedOut) {
        throw new GeminiAppHelperError(
          probe.loggedOut ? 'logged_out' : probe.approvalPending ? 'approval_pending' : 'busy',
          'Gemini App is not ready for a new chat.'
        )
      }
      const timeline = createProviderTimelineAssembler({
        sink,
        sessionId,
        agent: GEMINI_APP_AGENT_ID,
        generation,
        namespace: probe.conversation
      })
      const owned: GeminiAppOwnedSession = {
        sessionId,
        fence: input.fence,
        acquisitionGeneration: generation,
        helper,
        accountFingerprint: probe.accountFingerprint,
        conversation: probe.conversation,
        timeline,
        activeTurnId: null,
        disposed: false
      }
      this.sessions.set(sessionId, owned)
      this.publicSessions.set(sessionId, {
        phase: 'idle',
        conversation: probe.conversation,
        activeTurnId: null
      })
      return {
        process,
        acquisitionGeneration: generation,
        launchAccount: { kind: 'untracked' }
      }
    } catch (error) {
      await helper?.close()
      throw new AgentSessionAcquisitionRefusal(
        helperErrorMessage(error),
        acquisitionRefusalReason(error)
      )
    }
  }

  open: StructuredAgentSessionAdapter['open'] = async (input) => {
    const session = this.session(input.sessionId, input.fence)
    if (session.acquisitionGeneration !== input.acquisitionGeneration) {
      throw new AgentSessionAcquisitionRefusal(
        'Gemini App helper acquisition changed before the chat opened.',
        'launchPreparationFailed'
      )
    }
    try {
      const probe = await session.helper.verify({
        sessionId: input.sessionId,
        signal: input.signal
      })
      this.assertSameSurface(session, probe)
      const link: AgentSessionProviderHandleLink = {
        linkId: randomUUID(),
        handle: {
          transport: GEMINI_APP_HANDLE_TRANSPORT,
          agent: GEMINI_APP_AGENT_ID,
          nativeId: session.conversation
        },
        origin: 'created',
        mintedAtFence: input.fence,
        observedAt: Date.now()
      }
      return {
        newConversation: true,
        link,
        reportedOptions: { current: {} }
      }
    } catch (error) {
      throw new AgentSessionAcquisitionRefusal(
        helperErrorMessage(error),
        acquisitionRefusalReason(error)
      )
    }
  }

  async dispatch(
    input: Parameters<StructuredAgentSessionAdapter['dispatch']>[0]
  ): Promise<AgentSessionDispatchOutcome> {
    const session = this.session(input.sessionId, input.fence)
    if (input.isCurrent?.() === false) {
      return rejectedOutcome('Gemini App chat is no longer the current session.')
    }
    if (session.activeTurnId) {
      return rejectedOutcome('Gemini App is still completing the previous response.')
    }
    let text: string
    try {
      text = promptText(input.body, input.prependedContext)
    } catch (error) {
      return rejectedOutcome(helperErrorMessage(error))
    }

    await input.beforeDispatch?.()
    input.signal?.throwIfAborted()
    input.onInputPreparation?.()

    let submitted: Promise<AgentSessionDispatchOutcome> | undefined
    const enqueue = (
      _mode: string,
      _inheritRunning: boolean,
      body?: typeof input.body
    ): { kind: 'sent'; response: Promise<unknown> } => {
      if (submitted) {
        throw new StructuredAgentSessionInputNotAdmitted()
      }
      if (body && body !== input.body) {
        try {
          text = promptText(body, input.prependedContext)
        } catch (error) {
          submitted = Promise.resolve(rejectedOutcome(helperErrorMessage(error)))
          return { kind: 'sent', response: submitted }
        }
      }
      input.onExecutionSnapshot?.()
      submitted = this.insertAndSend(session, input, text)
      return { kind: 'sent', response: submitted }
    }

    try {
      const admission = input.admitFreshInput
        ? await input.admitFreshInput(enqueue, input.signal, 'fresh')
        : enqueue('ask', false)
      if (admission.kind !== 'sent' || !submitted) {
        return rejectedOutcome('Gemini App did not admit the prompt for delivery.')
      }
      await admission.response
      return await submitted
    } catch (error) {
      if (error instanceof StructuredAgentSessionInputNotAdmitted) {
        return error.outcome ?? rejectedOutcome('Gemini App prompt was not admitted.')
      }
      return rejectedOutcome(helperErrorMessage(error))
    }
  }

  private async insertAndSend(
    session: GeminiAppOwnedSession,
    input: Parameters<StructuredAgentSessionAdapter['dispatch']>[0],
    text: string
  ): Promise<AgentSessionDispatchOutcome> {
    const tag = randomUUID()
    const framedPrompt = frameGeminiAppPrompt(text, tag)
    input.signal?.throwIfAborted()
    await session.helper.insert({
      sessionId: session.sessionId,
      conversation: session.conversation,
      tag,
      text: framedPrompt,
      signal: input.signal
    })
    if (input.isCurrent?.() === false) {
      return rejectedOutcome(
        'Gemini App prompt was inserted but not sent because the chat is no longer current. Inspect the composer.'
      )
    }

    let sendAttempted = false
    try {
      input.signal?.throwIfAborted()
      sendAttempted = true
      await session.helper.send({
        sessionId: session.sessionId,
        conversation: session.conversation,
        tag,
        signal: input.signal
      })
    } catch (error) {
      if (sendAttempted) {
        return { state: 'unknown', reason: helperErrorMessage(error) }
      }
      throw error
    }

    const turnId = randomUUID()
    try {
      applyEvent(session.timeline, {
        type: 'turn.open',
        turn: turnId,
        at: input.requestedAt ?? Date.now()
      })
      const providerIdentity = session.timeline.openTurnIdentity
      if (!providerIdentity) {
        return {
          state: 'unknown',
          reason: 'Gemini App turn was sent but its journal identity was not opened.'
        }
      }
      applyEvent(session.timeline, {
        type: 'input.accepted',
        clientMessageId: input.clientMessageId,
        requestedAt: input.requestedAt ?? Date.now(),
        join: { thread: session.conversation, turn: turnId }
      })

      session.activeTurnId = turnId
      this.updatePublicState(session, 'sent', turnId)
      void this.finishTurn(session, turnId, tag, text)
        .catch(async (error: unknown) => {
          try {
            await this.publishFailure(session, turnId, helperErrorMessage(error))
          } catch (publishError) {
            this.deps.logger.warn('Gemini App failure could not be published to the journal', {
              scope: 'gemini-app',
              sessionId: session.sessionId,
              error: publishError
            })
          }
        })
        .finally(() => {
          if (session.activeTurnId === turnId) session.activeTurnId = null
          if (this.publicSessions.get(session.sessionId)?.phase !== 'complete') {
            this.updatePublicState(session, 'idle', null)
          }
        })
      return { state: 'accepted', providerIdentity }
    } catch (error) {
      return { state: 'unknown', reason: helperErrorMessage(error) }
    }
  }

  private async finishTurn(
    session: GeminiAppOwnedSession,
    turnId: string,
    initialTag: string,
    text: string
  ): Promise<void> {
    let tag = initialTag
    for (let attempt = 0; attempt < 2; attempt++) {
      this.updatePublicState(session, 'sent', turnId)
      await session.helper.wait({
        sessionId: session.sessionId,
        conversation: session.conversation,
        tag
      })
      const result = await session.helper.read({
        sessionId: session.sessionId,
        conversation: session.conversation,
        tag
      })
      const parsed = parseGeminiAppReply(result.segments, tag)
      if (parsed.kind === 'reply') {
        applyEvent(session.timeline, {
          type: 'text.delta',
          item: { id: `gemini-app:${turnId}` },
          channel: 'assistant',
          text: parsed.text,
          join: { thread: session.conversation, turn: turnId }
        })
        applyEvent(session.timeline, {
          type: 'text.close',
          item: { id: `gemini-app:${turnId}` },
          text: parsed.text,
          join: { thread: session.conversation, turn: turnId }
        })
        applyEvent(session.timeline, {
          type: 'turn.end',
          turn: turnId,
          at: Date.now(),
          state: 'completed',
          outcome: 'success'
        })
        this.updatePublicState(session, 'complete', null)
        return
      }
      if (attempt > 0) {
        throw new GeminiAppHelperError(
          'framing_error',
          'Gemini App returned its generic failure twice. No reply was accepted.'
        )
      }
      tag = randomUUID()
      await session.helper.insert({
        sessionId: session.sessionId,
        conversation: session.conversation,
        tag,
        text: frameGeminiAppPrompt(text, tag)
      })
      await session.helper.send({
        sessionId: session.sessionId,
        conversation: session.conversation,
        tag
      })
    }
  }

  private async publishFailure(
    session: GeminiAppOwnedSession,
    turnId: string,
    message: string
  ): Promise<void> {
    if (session.disposed) return
    const item = { id: `gemini-app-error:${turnId}` }
    applyEvent(session.timeline, {
      type: 'text.delta',
      item,
      channel: 'assistant',
      text: message,
      join: { thread: session.conversation, turn: turnId }
    })
    applyEvent(session.timeline, {
      type: 'text.close',
      item,
      text: message,
      join: { thread: session.conversation, turn: turnId }
    })
    applyEvent(session.timeline, {
      type: 'turn.end',
      turn: turnId,
      at: Date.now(),
      state: 'completed',
      outcome: 'failure'
    })
  }

  private updatePublicState(
    session: GeminiAppOwnedSession,
    phase: GeminiAppSessionState['phase'],
    activeTurnId: string | null
  ): void {
    this.publicSessions.set(session.sessionId, {
      phase,
      conversation: session.conversation,
      activeTurnId
    })
  }

  private assertSameSurface(
    session: GeminiAppOwnedSession,
    probe: Awaited<ReturnType<GeminiAppHelperClient['verify']>>
  ): void {
    if (
      probe.conversation !== session.conversation ||
      probe.accountFingerprint !== session.accountFingerprint
    ) {
      throw new GeminiAppHelperError(
        'account_changed',
        'The prepared Gemini App conversation or signed-in account changed.'
      )
    }
  }

  cancelTurn: StructuredAgentSessionAdapter['cancelTurn'] = async () => ({ cancelled: false })

  answerPrompt: StructuredAgentSessionAdapter['answerPrompt'] = async (input) => {
    throw new AgentSessionPromptUnavailableError(input.itemId)
  }

  setOption: StructuredAgentSessionAdapter['setOption'] = async () => {
    throw new Error(`${DISPLAY_NAME} options are managed inside the Gemini app.`)
  }

  liveTurnId = (sessionId: string): string | null =>
    this.sessions.get(sessionId)?.activeTurnId ?? null

  holdsDispatch = (sessionId: string): boolean =>
    this.sessions.get(sessionId)?.activeTurnId !== null &&
    this.sessions.get(sessionId)?.activeTurnId !== undefined

  hasOwnedAcquisition = (sessionId: string): boolean =>
    this.sessions.get(sessionId)?.helper.isRunning ?? false

  holdsLiveProviderProcess = (sessionId: string, acquisitionGeneration: string): boolean => {
    const session = this.sessions.get(sessionId)
    return session?.acquisitionGeneration === acquisitionGeneration && session.helper.isRunning
  }

  releaseAcquisition = async (input: { sessionId: string }): Promise<boolean> =>
    this.closeOwnedSession(input.sessionId)

  closeSession = async (sessionId: string): Promise<boolean> =>
    this.closeOwnedSession(sessionId)

  forceCloseSession = async (sessionId: string): Promise<boolean> =>
    this.closeOwnedSession(sessionId)

  disposeSession = async (sessionId: string): Promise<boolean> =>
    this.closeOwnedSession(sessionId)

  private async closeOwnedSession(sessionId: string): Promise<boolean> {
    const session = this.sessions.get(sessionId)
    if (!session) return true
    session.disposed = true
    session.timeline.dispose()
    const closed = await session.helper.close()
    this.sessions.delete(sessionId)
    this.publicSessions.delete(sessionId)
    return closed
  }

  closeAll = async (): Promise<void> => {
    await Promise.all(
      [...this.sessions.keys()].map((sessionId) => this.closeOwnedSession(sessionId))
    )
  }

  getSessionState(sessionId: string): GeminiAppSessionState | undefined {
    const state = this.publicSessions.get(sessionId)
    return state ? { ...state } : undefined
  }

  private session(sessionId: string, fence: number): GeminiAppOwnedSession {
    const session = this.sessions.get(sessionId)
    if (!session || session.fence !== fence || session.disposed) {
      throw new AgentSessionAcquisitionRefusal(
        'Gemini App helper is no longer attached to this chat.',
        'launchPreparationFailed'
      )
    }
    return session
  }

  get agentId(): string {
    return GEMINI_APP_AGENT_ID
  }
}
