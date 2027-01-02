import {
  MAX_INPUT_PREPARATION_PASSES,
  refuseUnstableInput
} from '../../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import { codexAcquireCatalogListing } from '../catalog/codex-structured-catalog-entry'
import { listCodexModelPages } from '../catalog/codex-structured-model-catalog'
import { checkDispatchAuthority } from './codex-structured-dispatch-authority'
import { codexRunningOrOpeningTurn } from './codex-structured-turn-open-wait'
import {
  codexPickedSkillText,
  pickedSkillsInText
} from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type {
  AgentJournalMessageItem,
  OutgoingAgentMessage
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { hasReachedAppVersion } from '#shared/app-lifecycle/identity/app-version'
import type { NativeChatBlock } from '../../../../shared/native-chat/native-chat-types'
import { codexTurnContext } from './codex-turn-context-input'
import { isCodexAppServerRequestError } from '../../app-server/codex-app-server-request-error'
import { isCodexAppServerUnsupportedError } from '../../app-server/codex-app-server-session'
import type { CodexTurnHost, CodexTurnInput } from './codex-structured-turn-contract'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  commitInputDecision,
  StructuredAgentSessionInputNotAdmitted,
  type StructuredAgentSessionAdmitFreshInput
} from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { isBoundProviderChildExitedError } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-acquire-aborts'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { codexDispatchRejection } from './codex-structured-turn-end-settlement'
import type { AgentSessionExecutionOptions } from '../../../../shared/agent-session/options/protocol/agent-session-execution-options'
import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { captureCodexMessageCompilerInputs } from '../catalog/codex-structured-service-tier'
import {
  CODEX_MESSAGE_CONTROL_KEYS,
  compileCodexMessageOptions,
  type StructuredMessageSteeringInputs
} from '../../../../shared/agent-session/options/codex-message-compiler'

/** Captured fields are overrides; omitted fields inherit the native thread's state. */
export async function resolvedCodexMessageOptions(
  session: CodexSession,
  choices: AgentSessionExecutionOptions | undefined
): Promise<Readonly<Record<string, string>> | undefined> {
  if (choices === undefined) {
    return undefined
  }
  return compileCodexMessageOptions(captureCodexMessageCompilerInputs(session), choices)
}

/** An exact child-bound observation, with candidate-independent compiler inputs. */
export function readCodexMessageSteeringInputs(
  session: CodexSession | undefined,
  input: { fence: number; acquisitionGeneration: string | null }
): StructuredMessageSteeringInputs {
  if (
    !session ||
    session.ended ||
    session.connection.closed ||
    session.fence !== input.fence ||
    session.acquisitionGeneration !== input.acquisitionGeneration ||
    !session.appliedTurnInputOptions
  ) {
    return { kind: 'codex-unavailable' }
  }
  const defaults: Record<string, string> = {}
  for (const key of [...CODEX_MESSAGE_CONTROL_KEYS, 'fastMode']) {
    const value = session.options.get(key)
    if (value !== undefined) {
      defaults[key] = value
    }
  }
  return {
    kind: 'codex',
    compiler: {
      defaults,
      active: { ...session.appliedTurnOptions },
      activeInput: { ...session.appliedTurnInputOptions }
    },
    ...(session.writingAnswer ? { writingAnswer: true as const } : {}),
    sleepingUntil: session.sleepingUntil
  }
}

/** Revalidate outside host ordering and re-enter for the final synchronous start or steer. */
function withPickedSkillRefresh(
  session: CodexSession,
  input: Parameters<StructuredAgentSessionAdapter['dispatch']>[0]
): StructuredAgentSessionAdmitFreshInput | undefined {
  const { skillReport } = session
  if (!skillReport) {
    return input.admitFreshInput
  }
  let budget = 3_000
  let attempted: number | undefined
  return async (enqueue, signal, kind) => {
    for (let attempt = 0; attempt < MAX_INPUT_PREPARATION_PASSES; attempt += 1) {
      let refresh = false
      const write: Parameters<StructuredAgentSessionAdmitFreshInput>[0] = (mode, inherit, body) => {
        const picks = (body ?? input.body).skills
        if (!picks?.length || budget <= 0) {
          return enqueue(mode, inherit, body)
        }
        const skillsReady = () => {
          const generation = skillReport.pendingGeneration(picks)
          if (!generation || generation === attempted) {
            return true
          }
          refresh = true
          attempted = generation
          return false
        }
        if (!skillsReady()) {
          return { kind: 'prepare' }
        }
        const decision = enqueue(mode, inherit, body)
        return decision.kind === 'write'
          ? { ...decision, canWrite: () => skillsReady() && decision.canWrite?.() !== false }
          : decision
      }
      const admission = input.admitFreshInput
        ? await input.admitFreshInput(write, signal, kind)
        : commitInputDecision(
            write(
              (kind === 'steer' ? session.permissions?.appliedMode : undefined) ??
                session.permissions?.acquiredMode ??
                'ask',
              false
            )
          )
      if (!refresh || admission.kind !== 'prepare') {
        return admission
      }
      input.signal?.throwIfAborted()
      const start = performance.now()
      await waitForPromiseWithSignal(
        withTimeout(skillReport.refresh(), budget, undefined),
        input.signal
      )
      budget -= performance.now() - start
    }
    refuseUnstableInput()
  }
}

/** Check the live binding after options settle and again whenever the provider is about to write. */
export async function prepareCodexMessageDispatch(
  session: CodexSession,
  input: Parameters<StructuredAgentSessionAdapter['dispatch']>[0],
  registered: () => boolean
) {
  const checkAbort = () => {
    if (input.signal?.aborted) {
      const fact = isBoundProviderChildExitedError(input.signal.reason)
        ? (input.signal.reason.failure ?? agentSessionFailureFact('providerExited'))
        : agentSessionFailureFact('cancelled')
      throw new StructuredAgentSessionInputNotAdmitted({
        state: 'rejected',
        ...codexDispatchRejection({ ...fact, neverReachedAgent: true })
      })
    }
  }
  await input.beforeDispatch?.()
  checkAbort()
  input.onInputPreparation?.()
  const turnOptions = await waitForPromiseWithSignal(
    resolvedCodexMessageOptions(session, input.executionOptions),
    input.signal
  ).catch((error: unknown) => {
    checkAbort()
    throw error
  })
  checkAbort()
  return {
    ...input,
    turnOptions,
    admitFreshInput: withPickedSkillRefresh(session, input),
    isCurrent: () =>
      registered() &&
      !session.ended &&
      session.fence === input.fence &&
      input.isCurrent?.() !== false
  }
}

// Codex 0.175.0 keeps such a value whole up to 10,000 tokens of 4 bytes, and cuts a longer one.
const STANDING = { minVersion: '0.175.0', maxBytes: 39_900 } as const
const STANDING_IN_MESSAGE =
  '[Your SOUL.md was updated. It is too long for this note, so the newest one is in the message sent with it. It replaces all your earlier standing instructions.]'

/** Codex ranks a message below its opening instructions, so changed ones sent there are ignored. As
 *  application context they count, replace the last ones, and outlive a compaction. */
export function codexTurnParams(
  host: CodexTurnHost,
  { standing, ...body }: OutgoingAgentMessage,
  mcpAppContext?: string
) {
  const version = host.launchedCli?.runningVersion
  const mail = codexTurnContext(host, body)
  const apart = version && hasReachedAppVersion(version, STANDING.minVersion) ? standing : undefined
  const fits = apart && Buffer.byteLength(apart.text ?? '') <= STANDING.maxBytes
  const earlier =
    host.sentStanding?.threadId === host.threadId ? host.sentStanding.entries : undefined
  if (apart) {
    // Codex skips a repeat, but a compaction may have put older opening instructions after the last one.
    const entry = (text: string) =>
      ({ value: `${text}\n\n[Sent ${new Date().toISOString()}]`, kind: 'application' }) as const
    host.sentStanding = {
      threadId: host.threadId,
      entries: {
        ...earlier,
        ...(apart.text ? { orca_soul: entry(fits ? apart.text : STANDING_IN_MESSAGE) } : {}),
        ...(apart.rules ? { orca_rules: entry(apart.rules) } : {})
      }
    }
  }
  const words = (mail && body.beside?.blocks) ?? apart?.blocks ?? body.blocks
  const blocks =
    apart && !fits ? [{ type: 'text' as const, text: apart.text ?? '' }, ...words] : words
  // A set replaces the last one, so each carries the last standing entries along; Codex skips a repeat.
  const kept = apart ? host.sentStanding?.entries : earlier
  const additionalContext: typeof mail = apart || mail ? { ...mail, ...kept } : null
  return {
    input: turnInputFor(host, { ...body, blocks }, mcpAppContext),
    ...(additionalContext ? { additionalContext } : {})
  }
}

/** Writes the turn. A standing entry Codex refused is forgotten, so later mail never carries it along. */
export async function requestCodexTurn(
  host: CodexTurnHost,
  method: 'turn/start' | 'turn/steer',
  message: { body: OutgoingAgentMessage; mcpAppContext?: string },
  params: Record<string, unknown>,
  options: Parameters<CodexTurnHost['connection']['request']>[2]
): Promise<unknown> {
  const before = host.sentStanding
  const turn = codexTurnParams(host, message.body, message.mcpAppContext)
  const { sentStanding } = host
  try {
    return await host.connection.request(method, { ...params, ...turn }, options)
  } catch (error) {
    const refused = isCodexAppServerRequestError(error) || isCodexAppServerUnsupportedError(error)
    if (refused && host.sentStanding === sentStanding) {
      host.sentStanding = before
    }
    throw error
  }
}

function turnInputFor(
  host: CodexTurnHost,
  body: AgentJournalMessageItem,
  /** Leads the person's words, as the first text Codex reads. */
  mcpAppContext?: string
): Record<string, unknown>[] {
  const input: Record<string, unknown>[] = mcpAppContext
    ? [{ type: 'text', text: mcpAppContext }]
    : []
  const blocks = body.blocks as NativeChatBlock[]
  const text = blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
  const picked = pickedSkillsInText(text, body.skills ?? [], ['$', '/'])
  const fallback = picked.filter((skill) => host.skillReport?.hasSkillPath(skill.path) === false)
  for (const block of blocks) {
    if (block.type === 'text' && block.text.length > 0) {
      input.push({
        type: 'text',
        text: codexPickedSkillText(block.text, fallback)
      })
    } else if (block.type === 'image-ref' && block.path) {
      input.push({ type: 'localImage', path: block.path })
    } else if (block.type === 'image-ref' && block.url) {
      input.push({ type: 'image', url: block.url })
    }
  }
  // Keep slash text for a file pick. A stale path would suppress Codex's plain $name resolution.
  for (const skill of picked) {
    if (!fallback.includes(skill)) {
      input.push({ type: 'skill', name: skill.name, path: skill.path })
    }
  }
  return input
}

export async function prepareCodexKickoffTurn(host: CodexTurnHost, input: CodexTurnInput) {
  try {
    const runningTurnId = await codexRunningOrOpeningTurn(host, input.signal)
    const options = input.executionOptions ?? input.turnOptions
    if (
      runningTurnId !== null ||
      input.body.origin !== 'bot-created' ||
      !(options ? options.effort : host.options.get('effort')) ||
      codexAcquireCatalogListing(host.catalogAccess)?.models.length
    ) {
      return { runningTurnId }
    }
    checkDispatchAuthority(host, input.clientMessageId, input.signal, input.isCurrent)
    const deadline = Date.now() + 3_000
    const listing = listCodexModelPages(async (params) => {
      const timeoutMs = deadline - Date.now()
      if (timeoutMs <= 0 || input.signal?.aborted) {
        return undefined
      }
      // An unavailable later page must not erase the rows already returned.
      return withTimeout(
        host.connection.request('model/list', params, { timeoutMs }),
        timeoutMs,
        undefined
      )
    })
    const { models: kickoffModels } = await waitForPromiseWithSignal(listing, input.signal)
    checkDispatchAuthority(host, input.clientMessageId, input.signal, input.isCurrent)
    return { runningTurnId: await codexRunningOrOpeningTurn(host, input.signal), kickoffModels }
  } catch (error) {
    host.dispatchEchoes.disarm(input.clientMessageId)
    checkDispatchAuthority(host, input.clientMessageId, input.signal, input.isCurrent)
    throw error
  }
}
