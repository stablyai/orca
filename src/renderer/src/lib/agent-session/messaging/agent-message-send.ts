import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { StructuredAgentSessionAttachment } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { ActiveAgentNotesSendResult } from './terminal/active-agent-note-send-result'
import type { AgentMessageTarget } from './agent-message-target'
import { sendNotesToActiveAgentSession } from './terminal/active-agent-note-send'
import {
  needsCrossHostNoteImageUpload,
  normalizeStructuredNoteImagePaths,
  prepareStructuredNoteImages,
  type StructuredNoteImageUploadDeps
} from './structured-note-image-upload'
import { relaunchFailedStructuredAgentSessionWithMessage } from '../launch/structured-agent-session-launch-message'
import { getStructuredAgentSessionLaunchLifecycle } from '../launch/structured-agent-session-launch-registry'
import { structuredAgentSessionLaunchHasRetainedInput } from '../launch/structured-agent-session-launch-input'
import { sendStructuredAgentSessionMessage } from '@/components/native-chat/session/structured/delivery/structured-agent-session-message-sender'
import type { StructuredAgentSessionAttachmentPreparation } from '@/components/native-chat/session/structured/delivery/structured-agent-session-send-slot'
import { UPLOAD_STALL_TIMEOUT_MS } from '@/components/native-chat/session/structured/delivery/structured-agent-session-upload-queue'
import {
  executionHostIdForStructuredTarget,
  structuredAgentSessionTargetForTab
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { resolveNativeChatRuntimeSessionAttachmentOwner } from '@/components/native-chat/attachments/uploads/native-chat-attachment-owner'
import { openBotChat } from '@/lib/bot-catalog'
import { botHostTarget } from '@/lib/bot-hosts'
import { useAppStore } from '@/store/index'

export { prepareStructuredNoteImages, type StructuredNoteImageUploadDeps }

type StructuredSendPreparation =
  | {
      ok: true
      attachments: StructuredAgentSessionAttachment[]
      prepareAttachments?: StructuredAgentSessionAttachmentPreparation
      prepareForRelaunch?: (
        sessionId: string,
        target: RuntimeClientTarget,
        controls?: { signal?: AbortSignal }
      ) => Promise<{ text: string; attachments: StructuredAgentSessionAttachment[] }>
      imagesIncomplete: () => boolean
      earlyRefusal: () => ActiveAgentNotesSendResult | null
    }
  | { ok: false; result: ActiveAgentNotesSendResult }

function createStructuredSendPreparation(
  input: {
    prompt: string
    imagePaths: readonly string[] | undefined
    sourceHostId: ExecutionHostId
    sessionId: string
    runtime: RuntimeClientTarget
  },
  deps: StructuredNoteImageUploadDeps
): StructuredSendPreparation {
  if (!needsCrossHostNoteImageUpload(input)) {
    const uniquePaths = normalizeStructuredNoteImagePaths(input.imagePaths)
    const sameHost = input.sourceHostId === executionHostIdForStructuredTarget(input.runtime)
    return {
      ok: true,
      attachments: sameHost ? uniquePaths.map((path) => ({ path, previewUri: '' })) : [],
      imagesIncomplete: () => false,
      earlyRefusal: () => null
    }
  }
  const resolveOwner = deps.resolveOwner ?? resolveNativeChatRuntimeSessionAttachmentOwner
  if (input.runtime.kind === 'environment') {
    const owner = resolveOwner({
      sessionId: input.sessionId,
      runtimeEnvironmentId: input.runtime.environmentId
    })
    if (owner.kind !== 'runtime-session') {
      return { ok: false, result: { status: 'not-ready', code: 'session-send-refused' } }
    }
  }

  let incomplete = false
  let refusal: ActiveAgentNotesSendResult | null = null

  const runPrepare = async (
    sessionId: string,
    runtime: RuntimeClientTarget,
    controls?: { signal?: AbortSignal; onProgress?: () => void; stallTimeoutMs?: number }
  ): Promise<{ text: string; attachments: StructuredAgentSessionAttachment[] }> => {
    const prepared = await prepareStructuredNoteImages(
      {
        prompt: input.prompt,
        imagePaths: input.imagePaths,
        sourceHostId: input.sourceHostId,
        sessionId,
        runtime
      },
      deps,
      controls
    )
    if (!prepared.ok) {
      refusal = prepared.result
      throw new Error('Attachment upload owner unavailable')
    }
    incomplete = Boolean(prepared.imagesIncomplete)
    return { text: prepared.prompt, attachments: prepared.attachments }
  }

  return {
    ok: true,
    attachments: [],
    prepareAttachments: (_input, _isCurrent, controls) =>
      runPrepare(input.sessionId, input.runtime, {
        signal: controls?.signal,
        onProgress: controls?.onProgress,
        ...(deps.stallTimeoutMs !== undefined ? { stallTimeoutMs: deps.stallTimeoutMs } : {})
      }),
    prepareForRelaunch: (sessionId, runtime, controls) =>
      runPrepare(sessionId, runtime, {
        signal: controls?.signal,
        stallTimeoutMs: deps.stallTimeoutMs ?? UPLOAD_STALL_TIMEOUT_MS
      }),
    imagesIncomplete: () => incomplete,
    earlyRefusal: () => refusal
  }
}

function settledStructuredSendResult(
  outcome: 'recorded' | 'unconfirmed' | 'other',
  prep: Extract<StructuredSendPreparation, { ok: true }>
): ActiveAgentNotesSendResult {
  if (outcome === 'recorded') {
    return prep.imagesIncomplete() ? { status: 'sent-without-all-images' } : { status: 'sent' }
  }
  if (outcome === 'unconfirmed') {
    return { status: 'unconfirmed', code: 'runtime-unverifiable' }
  }
  return prep.earlyRefusal() ?? { status: 'not-writable', code: 'session-send-refused' }
}

export async function sendMessageToAgent(
  args: {
    worktreeId: string
    target: AgentMessageTarget
    prompt: string
    /** Optional image paths (e.g. browser annotation screenshots) to attach to structured/bot chats. */
    imagePaths?: readonly string[]
    /** Execution host where `imagePaths` live; defaults to local. */
    sourceHostId?: ExecutionHostId
    /** False leaves the prompt unsent in a terminal agent's input; a chat takes it in its composer instead. */
    submit?: boolean
  },
  deps: StructuredNoteImageUploadDeps = {}
): Promise<ActiveAgentNotesSendResult> {
  const { target, worktreeId, submit = true, imagePaths } = args
  const prompt = args.prompt.trim()
  if (!prompt) {
    return { status: 'empty', code: 'empty' }
  }
  if (target.kind === 'terminal') {
    return sendNotesToActiveAgentSession({
      worktreeId: target.worktreeId ?? worktreeId,
      prompt,
      noteTarget: { tabId: target.tabId, leafId: target.leafId },
      ...(submit ? {} : { submit: false })
    })
  }
  // A chat's unsent text belongs in its composer; this path only sends to it.
  if (!submit) {
    return { status: 'not-writable', code: 'session-send-refused' }
  }
  const sourceHostId = args.sourceHostId ?? LOCAL_EXECUTION_HOST_ID

  if (target.kind === 'bot-chat') {
    let runtime: RuntimeClientTarget
    try {
      runtime = botHostTarget(target.hostId)
    } catch {
      return { status: 'not-writable', code: 'session-send-refused' }
    }
    let sessionId = target.sessionId?.trim() || ''
    if (!sessionId) {
      try {
        sessionId = await openBotChat({ id: target.botId, hostId: target.hostId })
      } catch {
        return { status: 'not-writable', code: 'session-send-refused' }
      }
    }
    if (!sessionId) {
      return { status: 'not-writable', code: 'session-send-refused' }
    }
    const prep = createStructuredSendPreparation(
      { prompt, imagePaths, sourceHostId, sessionId, runtime },
      deps
    )
    if (!prep.ok) {
      return prep.result
    }
    const sent = sendStructuredAgentSessionMessage({
      sessionId,
      target: runtime,
      text: prompt,
      ...(prep.attachments.length > 0 ? { attachments: prep.attachments } : {}),
      ...(prep.prepareAttachments ? { prepareAttachments: prep.prepareAttachments } : {}),
      delivery: 'queue-if-active',
      callerKeepsText: true
    })
    if (!sent) {
      return { status: 'not-ready', code: 'session-send-refused' }
    }
    const outcome = await sent.outcome
    return settledStructuredSendResult(
      outcome === 'recorded' ? 'recorded' : outcome === 'unconfirmed' ? 'unconfirmed' : 'other',
      prep
    )
  }

  const targetWorktreeId = target.worktreeId ?? worktreeId
  const state = useAppStore.getState()
  const tab = (state.unifiedTabsByWorktree[targetWorktreeId] ?? []).find(
    (candidate) =>
      candidate.contentType === 'agent-session' && candidate.entityId === target.sessionId
  )
  const runtime =
    target.runtimeTarget ?? (tab ? structuredAgentSessionTargetForTab(state, tab) : null)
  if (!runtime) {
    return { status: 'not-writable', code: 'session-send-refused' }
  }
  const lifecycle = getStructuredAgentSessionLaunchLifecycle(targetWorktreeId, target.sessionId)
  // A chat still starting takes no send yet: the notes wait, as its composer would.
  if (
    lifecycle === 'pending' ||
    (lifecycle === 'visibility-unknown' &&
      !structuredAgentSessionLaunchHasRetainedInput(targetWorktreeId, target.sessionId))
  ) {
    return { status: 'not-ready', code: 'session-send-refused' }
  }
  const prep = createStructuredSendPreparation(
    { prompt, imagePaths, sourceHostId, sessionId: target.sessionId, runtime },
    deps
  )
  if (!prep.ok) {
    return prep.result
  }
  const relaunched = relaunchFailedStructuredAgentSessionWithMessage(
    targetWorktreeId,
    target.sessionId,
    prompt,
    {
      callerKeepsText: true,
      ...(prep.attachments.length > 0 ? { attachments: prep.attachments } : {}),
      ...(prep.prepareForRelaunch ? { prepare: prep.prepareForRelaunch } : {})
    }
  )
  if (relaunched) {
    const result = await relaunched
    return settledStructuredSendResult(
      result.delivered ? 'recorded' : result.unconfirmed ? 'unconfirmed' : 'other',
      prep
    )
  }
  const sent = sendStructuredAgentSessionMessage({
    sessionId: target.sessionId,
    target: runtime,
    text: prompt,
    ...(prep.attachments.length > 0 ? { attachments: prep.attachments } : {}),
    ...(prep.prepareAttachments ? { prepareAttachments: prep.prepareAttachments } : {}),
    ...(target.delivery ? { delivery: target.delivery } : {}),
    callerKeepsText: true
  })
  // The chat's own send is still out: the notes wait, as its composer would.
  if (!sent) {
    return { status: 'not-ready', code: 'session-send-refused' }
  }
  const outcome = await sent.outcome
  return settledStructuredSendResult(
    outcome === 'recorded' ? 'recorded' : outcome === 'unconfirmed' ? 'unconfirmed' : 'other',
    prep
  )
}
