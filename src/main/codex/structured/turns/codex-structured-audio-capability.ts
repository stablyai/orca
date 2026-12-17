import { captureCodexMessageCompilerInputs } from '../catalog/codex-structured-service-tier'
import { compileCodexMessageOptions } from '../../../../shared/agent-session/options/codex-message-compiler'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { StructuredAgentSessionInputNotAdmitted } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { codexAcquireCatalogListing } from '../catalog/codex-structured-catalog-entry'
import {
  listCodexModelPages,
  type CodexModelPages
} from '../catalog/codex-structured-model-catalog'
import { checkDispatchAuthority } from './codex-structured-dispatch-authority'
import type { CodexTurnHost, CodexTurnInput } from './codex-structured-turn-contract'
import { codexDispatchRejection } from './codex-structured-turn-end-settlement'

export function hasCodexAudioBlocks(body: AgentJournalMessageItem): boolean {
  return body.blocks.some((block) => block.type === 'audio')
}

export function nonEmptyCodexModel(model: string | null | undefined): string | undefined {
  if (typeof model !== 'string') {
    return undefined
  }
  const trimmed = model.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

/** Proven model for an active turn; sessions tracking turn models refuse unproven turns. */
export function activeCodexTurnModel(host: CodexTurnHost, turnId: string): string | undefined {
  return nonEmptyCodexModel(host.activeTurnModels?.get(turnId))
}

export function requestedCodexTurnModel(
  host: Pick<CodexTurnHost, 'options'>,
  input: Pick<CodexTurnInput, 'turnOptions' | 'executionOptions'>
): string | undefined {
  const explicit = input.turnOptions ?? input.executionOptions
  const raw = explicit !== undefined ? explicit.model : host.options.get('model')
  return raw === undefined ? undefined : raw.trim()
}

/** Every active or opening turn must prove the exact receiving model before audio can write. */
export function activeCodexTurnsProveModel(
  host: CodexTurnHost,
  turnIds: readonly string[],
  model: string
): boolean {
  return turnIds.every((turnId) => activeCodexTurnModel(host, turnId) === model)
}

export function refuseCodexAudioInput(
  host: Pick<CodexTurnHost, 'dispatchEchoes' | 'account'>,
  clientMessageId: string
): never {
  host.dispatchEchoes.disarm(clientMessageId)
  throw new StructuredAgentSessionInputNotAdmitted({
    state: 'rejected',
    ...codexDispatchRejection(
      agentSessionFailureFact('attachmentInvalid', { neverReachedAgent: true }),
      host.account
    )
  })
}

function modelSupportsAudio(
  models: readonly { id: string; supportsAudio?: boolean }[],
  modelId: string
): boolean {
  return models.some((entry) => entry.id === modelId && entry.supportsAudio === true)
}

/** Verify audio support via a verified model/list catalog before any provider write. */
export async function verifyCodexAudioModel(
  host: CodexTurnHost,
  model: string | undefined,
  options: {
    clientMessageId: string
    timeoutMs?: number
    signal?: AbortSignal
    isCurrent?: () => boolean
  }
): Promise<string> {
  const modelId = nonEmptyCodexModel(model)
  if (!modelId) {
    refuseCodexAudioInput(host, options.clientMessageId)
  }
  const verifiedCatalog = codexAcquireCatalogListing(host.catalogAccess, true)
  if (verifiedCatalog?.complete === true) {
    if (!modelSupportsAudio(verifiedCatalog.models, modelId)) {
      refuseCodexAudioInput(host, options.clientMessageId)
    }
    return modelId
  }
  checkDispatchAuthority(host, options.clientMessageId, options.signal, options.isCurrent)
  let pages: CodexModelPages
  try {
    pages = await waitForPromiseWithSignal(
      listCodexModelPages((params) =>
        host.connection.request('model/list', params, { timeoutMs: options.timeoutMs })
      ),
      options.signal
    )
  } catch {
    checkDispatchAuthority(host, options.clientMessageId, options.signal, options.isCurrent)
    refuseCodexAudioInput(host, options.clientMessageId)
  }
  checkDispatchAuthority(host, options.clientMessageId, options.signal, options.isCurrent)
  if (!modelSupportsAudio(pages.models, modelId)) {
    refuseCodexAudioInput(host, options.clientMessageId)
  }
  return modelId
}

function openingTurnIds(host: CodexTurnHost) {
  const open = new Set(host.activeTurnIds)
  const opening = [
    host.dispatchEchoes.answeredUnopenedTurn(host.threadId, open),
    host.dispatchEchoes.answeredTurnLeftUnopened(host.threadId, open)
  ].filter((turnId): turnId is string => turnId !== null)
  return { open, opening }
}

export async function verifyFreshAudio(
  host: CodexTurnHost,
  input: CodexTurnInput & { timeoutMs?: number }
): Promise<string> {
  const previewRequested = compileCodexMessageOptions(
    captureCodexMessageCompilerInputs(host),
    input.turnOptions ?? Object.fromEntries(host.options)
  )
  const previewModel =
    previewRequested.model !== undefined
      ? nonEmptyCodexModel(previewRequested.model)
      : (nonEmptyCodexModel(host.appliedTurnOptions?.model) ??
        nonEmptyCodexModel(host.reportedOptions?.model))
  const explicitRequestedModel =
    input.executionOptions?.model === undefined ? undefined : input.executionOptions.model.trim()
  const { open, opening } = openingTurnIds(host)
  if (
    !previewModel ||
    (explicitRequestedModel !== undefined && explicitRequestedModel !== previewModel) ||
    !activeCodexTurnsProveModel(host, [...open, ...opening], previewModel)
  ) {
    refuseCodexAudioInput(host, input.clientMessageId)
  }
  return verifyCodexAudioModel(host, previewModel, {
    clientMessageId: input.clientMessageId,
    timeoutMs: input.timeoutMs,
    signal: input.signal,
    isCurrent: input.isCurrent
  })
}

export function checkReceivingTurn(
  host: CodexTurnHost,
  input: CodexTurnInput,
  body: AgentJournalMessageItem,
  nativeOptions: Readonly<Record<string, string>>,
  verifiedAudioModel?: string
) {
  const receivingModel =
    nativeOptions.model !== undefined
      ? nonEmptyCodexModel(nativeOptions.model)
      : (nonEmptyCodexModel(host.appliedTurnOptions?.model) ??
        nonEmptyCodexModel(host.reportedOptions?.model))
  // turn/start can steer into a running turn, or one Codex answered but Orca has not yet seen
  // start: an echo in one of these joined it.
  const { open, opening } = openingTurnIds(host)
  for (const id of host.activeTurnModels?.keys() ?? []) {
    if (!open.has(id) && !opening.includes(id)) {
      host.activeTurnModels?.delete(id)
    }
  }
  if (hasCodexAudioBlocks(body)) {
    const explicitRequestedModel =
      input.executionOptions?.model === undefined ? undefined : input.executionOptions.model.trim()
    if (
      !receivingModel ||
      receivingModel !== verifiedAudioModel ||
      (explicitRequestedModel !== undefined && explicitRequestedModel !== receivingModel) ||
      !activeCodexTurnsProveModel(host, [...open, ...opening], receivingModel)
    ) {
      refuseCodexAudioInput(host, input.clientMessageId)
    }
  }

  return { receivingModel, open, opening }
}
