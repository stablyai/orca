import type { StructuredAgentSessionProviderOpenResult } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-provider-open-contract'
import { providerTimelineSink } from '../../../native-chat/agent-session-timeline/provider-timeline-plan'
import { readRecord, readString } from '../catalog/zcode-model-catalog-rows'
import { ZcodeStructuredLane } from '../timeline/zcode-structured-lane'
import { createStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { zcodeReadOnlyToolAllowlist } from '../prompts/zcode-structured-read-only'
import { zcodeModeOfPermissionMode } from '../options/zcode-collaboration-modes'
import type { ZcodeStructuredSession } from './zcode-structured-session'

// The first request also waits for the desktop engine to load its runtime and provider profile.
const ZCODE_COLD_START_TIMEOUT_MS = 120_000

export async function openZcodeSession(
  session: ZcodeStructuredSession,
  signal: AbortSignal
): Promise<StructuredAgentSessionProviderOpenResult> {
  const sessionId = session.deps.acquire.identity.sessionId
  const timeout = session.deps.requestTimeoutMs ?? 30_000
  const throwIfAborted = (): void => {
    signal.throwIfAborted()
  }
  throwIfAborted()
  const choice = session.deps.launch.permissionMode
  const mode = choice && choice !== 'own' ? zcodeModeOfPermissionMode(choice) : undefined
  const resumed = session.deps.resumeSessionId
  const opened = await session.connection.request(
    resumed ? 'session/resume' : 'session/create',
    {
      workspace: workspaceParams(session),
      ...(resumed ? { sessionId: resumed } : mode ? { mode } : {}),
      ...sessionTools(session)
    },
    {
      timeoutMs: session.deps.requestTimeoutMs ?? ZCODE_COLD_START_TIMEOUT_MS,
      onReply: throwIfAborted
    }
  )
  throwIfAborted()
  const providerSessionId = readString(readRecord(readRecord(opened)?.session)?.sessionId)
  if (!providerSessionId) {
    throw new Error('ZCode did not return a session id')
  }
  // Never replace a missing conversation with an empty session on reconnect.
  if (resumed && providerSessionId !== resumed) {
    throw new Error('ZCode did not resume the requested conversation')
  }
  session.providerSessionId = providerSessionId
  // Apply the selected permissions before delivering input to a previously broader session.
  if (resumed && choice && choice !== 'own') {
    await session.options.write(
      session.connection,
      providerSessionId,
      'permissionMode',
      choice,
      timeout
    )
  }
  const subscription = await session.connection.request(
    'session/subscribe',
    {
      sessionId: providerSessionId,
      deliveryKind: 'desktop-continuous',
      includeSnapshot: true,
      afterSeq: 0
    },
    { timeoutMs: timeout, onReply: throwIfAborted }
  )
  throwIfAborted()
  const laneSink = providerTimelineSink(session.sinkForOpen())
  if (!laneSink) {
    throw new Error('zcode chats need a journal sink that accepts transitions')
  }
  session.lane = new ZcodeStructuredLane({
    sink: laneSink,
    sessionId,
    agent: 'zcode',
    generation: session.deps.generation,
    providerSessionId,
    logger: session.deps.logger ?? createStructuredAgentSessionLogger(),
    now: session.deps.now,
    onInputAccepted: (clientMessageId, providerTurnId, providerMessageId) =>
      session.turns.accept(
        clientMessageId,
        providerTurnId,
        providerMessageId ?? session.lane?.translator.inputMessageIdOf(providerTurnId) ?? null
      ),
    onFailed: (reason) =>
      session.deps.forceClose(
        sessionId,
        `Orca stopped ZCode after its chat journal refused a write (${reason})`
      )
  })
  // Couple journal backpressure to the provider reader: when the durable queue saturates it
  // pauses zcode's frames at the source instead of letting the lane's backlog grow unbounded.
  session.readingUnbind =
    session.sinkForOpen().bindReadingControl?.({
      pauseReading: () => session.connection.pauseReading?.(),
      resumeReading: () => session.connection.resumeReading?.()
    }) ?? null
  adoptSnapshot(session, readRecord(subscription)?.snapshot)
  // Queued frames land before any live event can arrive during the model-write await.
  session.drainEarly()
  // The person's saved model applies to new and resumed sessions alike: zcode's resumed
  // conversations keep their history but re-open on the backend's own last-used model.
  if (session.deps.launch.model) {
    const model = session.deps.launch.model
    await session.options.write(
      session.connection,
      providerSessionId,
      'model',
      `${model.providerId}/${model.modelId}`,
      timeout
    )
    if (model.reasoningLevel) {
      await session.options.write(
        session.connection,
        providerSessionId,
        'effort',
        model.reasoningLevel,
        timeout
      )
    }
  }
  session.publishOptionsFromOpen()
  session.probeCommands()
  return {
    link: {
      linkId: `zcode-${session.deps.acquire.fence}-${providerSessionId}`.slice(0, 128),
      handle: { transport: 'zcode-app-server', agent: 'zcode', nativeId: providerSessionId },
      origin: resumed ? 'resumed' : 'created',
      mintedAtFence: session.deps.acquire.fence,
      observedAt: session.deps.now()
    },
    reportedOptions: session.options.live(null).current
  }
}

function sessionTools(session: ZcodeStructuredSession): Record<string, unknown> {
  const { readOnly } = session.deps.launch
  return readOnly ? { toolAllowlist: zcodeReadOnlyToolAllowlist(readOnly) } : {}
}

function workspaceParams(session: ZcodeStructuredSession): {
  workspacePath: string
  workspaceKey: string
} {
  return { workspacePath: session.deps.launch.cwd, workspaceKey: session.deps.launch.cwd }
}

/** Replay the subscribe snapshot's projection facts; message rows come from live replays. */
function adoptSnapshot(session: ZcodeStructuredSession, snapshot: unknown): void {
  const record = readRecord(snapshot)
  const settings = readRecord(record?.settings)
  if (settings) {
    session.options.adoptProjectionSettings(settings)
  }
  const projection = readRecord(record?.projection)
  const window = typeof projection?.contextWindow === 'number' ? projection.contextWindow : null
  if (window !== null) {
    session.adoptSnapshotContextWindow(window)
  }
}
