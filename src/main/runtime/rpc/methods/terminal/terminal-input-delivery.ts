import type { AgentJournalTypedBy } from '#shared/agent-session/journal/agent-journal-typed-by'
import {
  isTerminalInputPaused,
  TerminalInputPausedError,
  type TerminalInputSource
} from '../../../terminal/input/terminal-input-admission'
import type { RpcCallerIdentity } from '../../callers/rpc-caller-identity'
import { InvalidArgumentError } from '../../core'
import { isTerminalQueryReply } from '../../../../../shared/terminal/protocol/queries/terminal-query-reply'
import type { RuntimeTerminalSend } from '../../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import type { RuntimeKey } from '../../../construction/runtime-key'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { TerminalViewsPart } from '../../../terminal/view/terminal-views-part'
import type { RuntimeTerminalDriverState } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  TERMINAL_INPUT_MAX_BYTES,
  TERMINAL_INPUT_TOO_LARGE_ERROR,
  isTerminalInputTooLargeWithYield
} from '../../../../../shared/terminal/input/terminal-input'
import { isPersonTypedTerminalInput } from '../../../../../shared/terminal/input/terminal-untyped-input'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { isDesktopBrowserBridgeHostEnabled } from '../../../desktop-browser-bridge/desktop-browser-bridge-host-state'
import { noteDesktopBrowserBridgeInputRequester } from '../../../desktop-browser-bridge/desktop-browser-bridge-requester'
import { getActiveRpcDesktopBridgeRequester } from '../../callers/active-call'
import type { TerminalViewportClient } from './terminal-stream-types'
import { getTerminalInputSequenceLedger } from './terminal-input-sequence-ledger'

export function terminalInputSourceForClient(
  client: TerminalViewportClient | undefined,
  caller?: RpcCallerIdentity
): TerminalInputSource {
  if (client?.type === 'mobile') {
    return 'mobile'
  }
  if (!client) {
    return 'legacy'
  }
  if (caller?.kind === 'local-cli') {
    return 'programmatic'
  }
  // Paired CLI versions already declare this source; authentication and floor remain unchanged.
  if (caller?.kind === 'paired-device' && client.type === 'desktop' && client.id === 'orca-cli') {
    return 'programmatic'
  }
  return 'desktop'
}

export function isTerminalInputLockedForClient(
  runtime: OrcaRuntimeService,
  ptyId: string,
  client: TerminalViewportClient | undefined
): boolean {
  return isTerminalInputPaused(runtime.parts.views, ptyId, terminalInputSourceForClient(client))
}

export async function assertTerminalSendTextWithinLimit(text: string | undefined): Promise<void> {
  if (!text) {
    return
  }
  // Validate paste-sized payloads outside Zod so large requests yield before dispatch.
  if (await isTerminalInputTooLargeWithYield(text, TERMINAL_INPUT_MAX_BYTES)) {
    throw new InvalidArgumentError(TERMINAL_INPUT_TOO_LARGE_ERROR)
  }
}

/** Replace mobile client-supplied ids (legacy phones send bearer tokens) with the non-secret paired device id. */
export function canonicalMobileViewportClient<T extends TerminalViewportClient>(
  client: T | undefined,
  pairedDeviceId: string | undefined
): T | undefined {
  if (client?.type === 'mobile' && pairedDeviceId) {
    return { ...client, id: pairedDeviceId }
  }
  return client
}

/** Validate a mobile terminal query-reply request and return the canonical client id for authority lookup. */
export function validateMobileQueryReplyClientId(
  params: {
    inputKind?: string
    text?: string
    enter?: unknown
    interrupt?: unknown
    agentPrompt?: unknown
    requireAgentStatus?: unknown
    client?: TerminalViewportClient
  },
  connectionClientId: string | undefined,
  canonicalClient: TerminalViewportClient | undefined
): string | null {
  if (params.inputKind !== 'query-reply') {
    return null
  }
  const rawId = connectionClientId ?? params.client?.id
  if (
    !params.text ||
    !isTerminalQueryReply(params.text) ||
    params.enter === true ||
    params.interrupt === true ||
    params.agentPrompt === true ||
    params.requireAgentStatus !== undefined ||
    params.client?.type !== 'mobile' ||
    !rawId ||
    (connectionClientId !== undefined && params.client.id !== connectionClientId)
  ) {
    throw new InvalidArgumentError('Invalid terminal query reply')
  }
  return canonicalClient?.id ?? rawId
}

export function resolveMobileFloorClientId(
  driver: RuntimeTerminalDriverState | null,
  client: TerminalViewportClient | undefined
): string | null {
  if (client?.type === 'mobile') {
    return client.id
  }
  if (!client && driver?.kind === 'mobile') {
    return driver.clientId
  }
  return null
}

export type TerminalStreamInputOutcome = 'delivered' | 'rejected' | 'failed' | 'paused'

function isTerminalStreamInputRejection(error: unknown): boolean {
  const message = errorMessage(error)
  return message.includes('terminal_not_writable') || message.includes('terminal_handle_stale')
}

export async function sendTerminalStreamInput(
  runtime: OrcaRuntimeService,
  args: {
    terminal: string
    text: string
    client: TerminalViewportClient | undefined
    isMobile: boolean
    typedBy?: () => AgentJournalTypedBy | undefined
    getDesktopBridgeRequesterPeerKey?: () => string | undefined
    isQueryReply?: boolean
    supportsQueryReplyInputFlag?: boolean
    arrivedAt?: number
    /** Waits for the provider's handoff; one that may have written is `failed`, not `rejected`. */
    requireWriteSettlement?: boolean
  }
): Promise<TerminalStreamInputOutcome> {
  const inputSource = terminalInputSourceForClient(args.client)
  const action = { text: args.text, enter: false, interrupt: false }
  const clientId = args.isMobile ? args.client?.id : undefined
  const floorClaim: MobileInputFloorClaimHolder = { current: null }
  const settlement = args.requireWriteSettlement ? { requireWriteSettlement: true as const } : {}
  try {
    const ptyId = clientId
      ? runtime.parts.records.resolveLiveLeafForHandle(args.terminal)?.ptyId
      : undefined
    if (ptyId && clientId && getTerminalInputSequenceLedger(runtime).isClosing(ptyId, clientId)) {
      return 'rejected'
    }
    const result = await runtime.parts.input.sendTerminal(args.terminal, action, {
      inputKind: 'driving',
      inputSource,
      arrivedAt: args.arrivedAt,
      ...settlement,
      ...(clientId
        ? {
            reserveWrite: (writePtyId: string) => {
              const claim = runtime.parts.views.beginMobileInputFloor(writePtyId, clientId)
              if (!claim) {
                throw new Error('mobile_input_floor_unavailable')
              }
              floorClaim.current = claim
            }
          }
        : {}),
      afterWrite: async (writtenPtyId) => {
        const typedBy = args.isQueryReply ? undefined : args.typedBy?.()
        if (typedBy) {
          runtime.parts.records.terminalRunFacts.noteTypedBy(writtenPtyId, args.text, typedBy)
        }
        await commitMobileInputFloorClaim(floorClaim)
      }
    })
    const outcome = streamInputOutcome(result)
    if (outcome === 'rejected') {
      floorClaim.current?.rollback()
    } else if (outcome === 'delivered' && !args.isQueryReply) {
      noteDesktopBridgeTerminalInput(
        runtime,
        args.terminal,
        () => args.getDesktopBridgeRequesterPeerKey?.(),
        { text: args.text, excludeQueryReplies: !args.supportsQueryReplyInputFlag }
      )
    }
    return outcome
  } catch (error) {
    floorClaim.current?.rollback()
    if (error instanceof TerminalInputPausedError) {
      return 'paused'
    }
    return isTerminalStreamInputRejection(error) ? 'rejected' : 'failed'
  }
}

function streamInputOutcome(result: RuntimeTerminalSend): TerminalStreamInputOutcome {
  if (result.writeSettlement?.outcome === 'unverifiable') {
    // Why: only bytes that may already be in flight are ambiguous; the rest are a proven refusal.
    return result.writeSettlement.bytesHandedToTransport ? 'failed' : 'rejected'
  }
  return result.accepted ? 'delivered' : 'rejected'
}

export type MobileInputFloorClaimHolder = {
  current: ReturnType<TerminalViewsPart['beginMobileInputFloor']>
}

export async function commitMobileInputFloorClaim(
  claim: MobileInputFloorClaimHolder
): Promise<void> {
  const current = claim.current
  if (!current) {
    return
  }
  try {
    await current.commit()
  } finally {
    // After runtime yields, reserve again if desktop reclaimed the floor before the next write.
    if (claim.current === current) {
      claim.current = null
    }
  }
}

export function getTerminalSendGuardRefusedReason(
  error: unknown
): 'no-agent' | 'permission' | 'approval-unseen' | undefined {
  const message = errorMessage(error)
  if (message.includes('terminal_guard_permission')) {
    return 'permission'
  }
  if (message.includes('terminal_guard_approval_unseen')) {
    return 'approval-unseen'
  }
  if (message.includes('terminal_guard_no_agent')) {
    return 'no-agent'
  }
  return undefined
}

export function isTerminalSendGuardNotWritable(error: unknown): boolean {
  const message = errorMessage(error)
  return message.includes('terminal_guard_not_writable')
}

function noteDesktopBridgeTerminalInput(
  runtime: RuntimeKey,
  terminal: string,
  getPeerKey: () => string | undefined,
  input: { enter?: unknown; interrupt?: unknown; text?: string; excludeQueryReplies?: boolean }
): void {
  const peerKey = isDesktopBrowserBridgeHostEnabled() ? getPeerKey() : undefined
  if (
    peerKey &&
    (input.enter === true ||
      input.interrupt === true ||
      (typeof input.text === 'string' &&
        isPersonTypedTerminalInput(input.text, {
          excludeQueryReplies: input.excludeQueryReplies
        })))
  ) {
    noteDesktopBrowserBridgeInputRequester(runtime, { kind: 'terminal', id: terminal }, peerKey)
  }
}

export function terminalSendAfterWrite(
  runtime: OrcaRuntimeService,
  params: {
    terminal: string
    inputKind?: string
    enter?: unknown
    interrupt?: unknown
    text?: string
  },
  mobileFloorClientId: string | null,
  mobileFloorClaim: MobileInputFloorClaimHolder,
  sentBy: AgentJournalTypedBy | undefined
): ((ptyId: string) => Promise<void>) | undefined {
  const typedBy = params.inputKind === 'query-reply' ? undefined : sentBy
  const peerKey =
    isDesktopBrowserBridgeHostEnabled() && params.inputKind !== 'query-reply'
      ? getActiveRpcDesktopBridgeRequester()?.peerKey
      : undefined
  const shouldPin =
    Boolean(peerKey) &&
    (params.enter === true ||
      params.interrupt === true ||
      (typeof params.text === 'string' && isPersonTypedTerminalInput(params.text)))
  const shouldCommitFloor = params.inputKind !== 'query-reply' && Boolean(mobileFloorClientId)
  if (!shouldPin && !shouldCommitFloor && !typedBy) {
    return undefined
  }
  return async (ptyId) => {
    if (typedBy) {
      const typed = params.enter === true || params.interrupt === true ? '\r' : (params.text ?? '')
      runtime.parts.records.terminalRunFacts.noteTypedBy(ptyId, typed, typedBy)
    }
    if (shouldPin && peerKey) {
      noteDesktopBrowserBridgeInputRequester(
        runtime,
        { kind: 'terminal', id: params.terminal },
        peerKey
      )
    }
    if (shouldCommitFloor) {
      await commitMobileInputFloorClaim(mobileFloorClaim)
    }
  }
}

export function assertTerminalSendExactPtyBinding(
  runtime: OrcaRuntimeService,
  handle: string,
  expectedPtyId: string | undefined
): void {
  try {
    if (
      expectedPtyId &&
      runtime.parts.records.resolveLiveLeafForHandle(handle)?.ptyId === expectedPtyId
    ) {
      return
    }
  } catch {
    // Fall through to the stable guarded-send result below.
  }
  throw new Error('terminal_guard_not_writable')
}
