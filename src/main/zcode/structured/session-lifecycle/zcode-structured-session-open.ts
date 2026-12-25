import type { StructuredAgentSessionProviderOpenResult } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-provider-open-contract'
import { errorMessage } from '../../../../shared/errors/error-message'
import { providerTimelineSink } from '../../../native-chat/agent-session-timeline/provider-timeline-plan'
import { readZcodeLevelChoices } from '../catalog/zcode-model-catalog-rows'
import { ZcodeStructuredLane } from '../timeline/zcode-structured-lane'
import {
  pushZcodeAccountConfig,
  readZcodeBuiltinTable
} from '../credentials/zcode-account-config-push'
import { createStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { writeZcodeInstructions } from '../launch/zcode-structured-instructions'
import { zcodeReadOnlyToolAllowlist } from '../prompts/zcode-structured-read-only'
import type { ZcodeStructuredSession } from './zcode-structured-session'

// The open handshake: push the account snapshot, create or resume the provider session,
// subscribe to its event stream, then apply the launch's model choice to a new session.

const MODE_BY_PERMISSION: Record<string, string> = {
  ask: 'build',
  'accept-edits': 'edit',
  'full-access': 'yolo'
}

export async function openZcodeSession(
  session: ZcodeStructuredSession,
  signal: AbortSignal
): Promise<StructuredAgentSessionProviderOpenResult> {
  const sessionId = session.deps.acquire.identity.sessionId
  const timeout = session.deps.requestTimeoutMs
  const throwIfAborted = (): void => {
    signal.throwIfAborted()
  }
  throwIfAborted()
  // Written before ZCode builds this session's prompt from the folder.
  if (session.deps.launch.instructions !== null) {
    await writeZcodeInstructions(session.deps.launch.cwd, session.deps.launch.instructions)
    throwIfAborted()
  }
  const table = readZcodeBuiltinTable(
    session.deps.launch.providerEnv.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE ?? null
  )
  if (!session.accountPushed) {
    const firstPush = await pushZcodeAccountConfig(
      session.connection,
      table,
      session.deps.credentials
    )
    session.accountPushed = firstPush.pushed
    // A refused push's declared ids are not selectable on this runtime; only a landed push menus them.
    session.declareModels(firstPush.pushed ? firstPush.declaredModels : [])
    if (firstPush.refusedStandaloneAccount) {
      session.deps.logger?.warn('zcode CLI refused the account push; its models stay unavailable', {
        scope: 'zcode-account-push',
        sessionId
      })
    }
    throwIfAborted()
  }
  const mode =
    session.deps.launch.permissionMode === undefined
      ? undefined
      : MODE_BY_PERMISSION[session.deps.launch.permissionMode]
  let providerSessionId: string | null = null
  if (session.deps.resumeSessionId) {
    providerSessionId = await resumeSession(session, session.deps.resumeSessionId, signal)
  }
  const resumed = providerSessionId !== null
  if (!providerSessionId) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: zcode app-server frames and provider responses own these payload shapes.
    const created = (await session.connection.request(
      'session/create',
      {
        workspace: { ...workspaceParams(session) },
        ...(mode ? { mode } : {}),
        ...sessionTools(session)
      },
      { timeoutMs: timeout, onReply: throwIfAborted }
    )) as { session?: unknown } | null
    providerSessionId = readString(readRecord(readRecord(created)?.session)?.sessionId)
  }
  if (!providerSessionId) {
    throw new Error('zcode app-server opened no session id')
  }
  session.providerSessionId = providerSessionId
  // A resume keeps zcode's stored collaboration mode; the launch's permission choice outranks it
  // (a chat opened with `ask` must never silently run in a stored `yolo`). Failing open here is
  // deliberate — an unapplied broader mode is worse than a retried start.
  if (resumed && session.deps.launch.permissionMode !== undefined) {
    await session.options.write(
      session.connection,
      providerSessionId,
      'permissionMode',
      session.deps.launch.permissionMode,
      timeout
    )
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: zcode app-server frames and provider responses own these payload shapes.
  const subscription = (await session.connection.request(
    'session/subscribe',
    {
      sessionId: providerSessionId,
      deliveryKind: 'desktop-continuous',
      includeSnapshot: true,
      afterSeq: 0
    },
    { timeoutMs: timeout, onReply: throwIfAborted }
  )) as { snapshot?: unknown } | null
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
  adoptSnapshot(session, subscription?.snapshot)
  // Queued frames land before any live event can arrive during the model-write await.
  session.drainEarly()
  // The person's saved model applies to new and resumed sessions alike: zcode's resumed
  // conversations keep their history but re-open on the backend's own last-used model.
  if (session.deps.launch.model) {
    const model = session.deps.launch.model
    await session.options
      .write(
        session.connection,
        providerSessionId,
        'model',
        `${model.providerId}/${model.modelId}`,
        timeout
      )
      .catch(() => undefined)
    if (model.reasoningLevel) {
      await session.options
        .write(session.connection, providerSessionId, 'effort', model.reasoningLevel, timeout)
        .catch(() => undefined)
    }
  }
  session.publishOptionsFromOpen()
  session.probeCommands()
  return {
    link: {
      linkId: `zcode-${session.deps.acquire.fence}-${providerSessionId}`.slice(0, 128),
      handle: { transport: 'zcode-app-server', agent: 'zcode', nativeId: providerSessionId },
      // Continuing a rewind fork changes the chain's root: it is a fork of the head, not a resume.
      ...(session.deps.launch.forkedFromKey
        ? {
            origin: 'forked' as const,
            forkedFromKey: session.deps.launch.forkedFromKey
          }
        : { origin: session.deps.resumeSessionId ? ('resumed' as const) : ('created' as const) }),
      mintedAtFence: session.deps.acquire.fence,
      observedAt: session.deps.now()
    },
    reportedOptions: session.options.live(null).current
  }
}

async function resumeSession(
  session: ZcodeStructuredSession,
  resumeSessionId: string,
  signal: AbortSignal
): Promise<string | null> {
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: zcode app-server frames and provider responses own these payload shapes.
    const resumed = (await session.connection.request(
      'session/resume',
      {
        sessionId: resumeSessionId,
        workspace: { ...workspaceParams(session) },
        ...sessionTools(session)
      },
      { timeoutMs: session.deps.requestTimeoutMs, onReply: () => signal.throwIfAborted() }
    )) as { session?: unknown } | null
    return readString(readRecord(readRecord(resumed)?.session)?.sessionId)
  } catch (error) {
    signal.throwIfAborted()
    const message = errorMessage(error)
    // Only an unknown/ended session restarts the conversation fresh; a timeout or lost
    // connection must not silently replace the provider history.
    if (/Session is not active|not found|Unknown session/u.test(message)) {
      return null
    }
    throw error
  }
}

/** What a session takes as it opens, a new one or a resumed one: how it may only read, and a bot's own servers. */
function sessionTools(session: ZcodeStructuredSession): Record<string, unknown> {
  const { mcpServers, readOnly } = session.deps.launch
  return {
    ...(readOnly ? { toolAllowlist: zcodeReadOnlyToolAllowlist(readOnly) } : {}),
    ...(mcpServers.length > 0 ? { mcpServers } : {})
  }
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
    // The push's declared list plus the snapshot's own level menu keep every plan model
    // selectable; the backend's `model.available` names only the live selection.
    const thought = readRecord(settings?.thoughtLevel)
    const levels = readZcodeLevelChoices(thought?.available)
    session.adoptDeclaredModelLevels(levels.length > 0 ? levels : undefined)
  }
  const projection = readRecord(record?.projection)
  const window = typeof projection?.contextWindow === 'number' ? projection.contextWindow : null
  if (window !== null) {
    session.adoptSnapshotContextWindow(window)
  }
}

function readRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: zcode app-server frames and provider responses own these payload shapes.
      (value as Record<string, unknown>)
    : null
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}
