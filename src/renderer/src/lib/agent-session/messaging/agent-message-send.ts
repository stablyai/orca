import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT,
  type AgentSessionAttachmentPathUploadResult
} from '../../../../../shared/agent-session/agent-session-attachments'
import type { StructuredAgentSessionAttachment } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { ActiveAgentNotesSendResult } from './terminal/active-agent-note-send-result'
import type { AgentMessageTarget } from './agent-message-target'
import {
  formatUnsupportedHostImageUploadPrompt,
  resolveCrossHostNoteImageUpload
} from './cross-workspace-notes-context'
import { sendNotesToActiveAgentSession } from './terminal/active-agent-note-send'
import { relaunchFailedStructuredAgentSessionWithMessage } from '../launch/structured-agent-session-launch-message'
import { getStructuredAgentSessionLaunchLifecycle } from '../launch/structured-agent-session-launch-registry'
import { structuredAgentSessionLaunchHasRetainedInput } from '../launch/structured-agent-session-launch-input'
import { sendStructuredAgentSessionMessage } from '@/components/native-chat/session/structured/delivery/structured-agent-session-message-sender'
import {
  executionHostIdForStructuredTarget,
  structuredAgentSessionTargetForTab
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { resolveNativeChatRuntimeSessionAttachmentOwner } from '@/components/native-chat/attachments/uploads/native-chat-attachment-owner'
import {
  prepareNativeChatSessionAttachmentUpload,
  uploadNativeChatSessionAttachmentPaths
} from '@/components/native-chat/attachments/uploads/native-chat-session-attachment-upload'
import { openBotChat } from '@/lib/bot-catalog'
import { botHostTarget } from '@/lib/bot-hosts'
import { useAppStore } from '@/store/index'

function uploadErrorReason(error: unknown): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim()
  }
  if (typeof error === 'string' && error.trim()) {
    return error.trim()
  }
  return 'upload failed'
}

export async function prepareStructuredNoteImages(
  input: {
    prompt: string
    imagePaths: readonly string[] | undefined
    sourceHostId: ExecutionHostId
    sessionId: string
    runtime: RuntimeClientTarget
  },
  deps: {
    resolveOwner?: typeof resolveNativeChatRuntimeSessionAttachmentOwner
    prepareUpload?: typeof prepareNativeChatSessionAttachmentUpload
    uploadPaths?: typeof uploadNativeChatSessionAttachmentPaths
  } = {}
): Promise<
  | { ok: true; prompt: string; attachments: StructuredAgentSessionAttachment[] }
  | { ok: false; result: ActiveAgentNotesSendResult }
> {
  const uniquePaths = [
    ...new Set((input.imagePaths ?? []).map((p) => p.trim()).filter(Boolean))
  ].slice(0, AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT)
  if (uniquePaths.length === 0) {
    return { ok: true, prompt: input.prompt, attachments: [] }
  }
  const targetHostId = executionHostIdForStructuredTarget(input.runtime)
  if (input.sourceHostId === targetHostId) {
    return {
      ok: true,
      prompt: input.prompt,
      attachments: uniquePaths.map((path) => ({ path, previewUri: '' }))
    }
  }
  if (input.sourceHostId === LOCAL_EXECUTION_HOST_ID && input.runtime.kind === 'environment') {
    const resolveOwner = deps.resolveOwner ?? resolveNativeChatRuntimeSessionAttachmentOwner
    const prepareUpload = deps.prepareUpload ?? prepareNativeChatSessionAttachmentUpload
    const uploadPaths = deps.uploadPaths ?? uploadNativeChatSessionAttachmentPaths
    const owner = resolveOwner({
      sessionId: input.sessionId,
      runtimeEnvironmentId: input.runtime.environmentId
    })
    if (owner.kind !== 'runtime-session') {
      return { ok: false, result: { status: 'not-ready', code: 'session-send-refused' } }
    }
    let uploadResult: AgentSessionAttachmentPathUploadResult
    try {
      const prepared = await prepareUpload(owner)
      if (!prepared.ok) {
        return {
          ok: true,
          prompt: formatUnsupportedHostImageUploadPrompt(input.prompt),
          attachments: []
        }
      }
      uploadResult = await uploadPaths(uniquePaths, prepared.target)
    } catch (error) {
      const reason = uploadErrorReason(error)
      uploadResult = {
        uploaded: [],
        skipped: [],
        failed: uniquePaths.map((sourcePath) => ({ sourcePath, reason }))
      }
    }
    const resolved = resolveCrossHostNoteImageUpload(input.prompt, uploadResult)
    return {
      ok: true,
      prompt: resolved.prompt,
      attachments: resolved.attachmentPaths.map((path) => ({ path, previewUri: '' }))
    }
  }
  // Remote/SSH source images live on another host that this client cannot upload from; keep paths in text only.
  return { ok: true, prompt: input.prompt, attachments: [] }
}

export async function sendMessageToAgent(args: {
  worktreeId: string
  target: AgentMessageTarget
  prompt: string
  /** Optional image paths (e.g. browser annotation screenshots) to attach to structured/bot chats. */
  imagePaths?: readonly string[]
  /** Execution host where `imagePaths` live; defaults to local. */
  sourceHostId?: ExecutionHostId
  /** False leaves the prompt unsent in a terminal agent's input; a chat takes it in its composer instead. */
  submit?: boolean
}): Promise<ActiveAgentNotesSendResult> {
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
    const preparedImages = await prepareStructuredNoteImages({
      prompt,
      imagePaths,
      sourceHostId,
      sessionId,
      runtime
    })
    if (!preparedImages.ok) {
      return preparedImages.result
    }
    const sent = sendStructuredAgentSessionMessage({
      sessionId,
      target: runtime,
      text: preparedImages.prompt,
      ...(preparedImages.attachments.length > 0 ? { attachments: preparedImages.attachments } : {}),
      delivery: 'queue-if-active',
      callerKeepsText: true
    })
    if (!sent) {
      return { status: 'not-ready', code: 'session-send-refused' }
    }
    const outcome = await sent.outcome
    return outcome === 'recorded'
      ? { status: 'sent' }
      : outcome === 'unconfirmed'
        ? { status: 'unconfirmed', code: 'runtime-unverifiable' }
        : { status: 'not-writable', code: 'session-send-refused' }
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
  const preparedImages = await prepareStructuredNoteImages({
    prompt,
    imagePaths,
    sourceHostId,
    sessionId: target.sessionId,
    runtime
  })
  if (!preparedImages.ok) {
    return preparedImages.result
  }
  const relaunched = relaunchFailedStructuredAgentSessionWithMessage(
    targetWorktreeId,
    target.sessionId,
    preparedImages.prompt,
    {
      callerKeepsText: true,
      ...(preparedImages.attachments.length > 0 ? { attachments: preparedImages.attachments } : {})
    }
  )
  if (relaunched) {
    const result = await relaunched
    return result.delivered
      ? { status: 'sent' }
      : result.unconfirmed
        ? { status: 'unconfirmed', code: 'runtime-unverifiable' }
        : { status: 'not-writable', code: 'session-send-refused' }
  }
  const sent = sendStructuredAgentSessionMessage({
    sessionId: target.sessionId,
    target: runtime,
    text: preparedImages.prompt,
    ...(preparedImages.attachments.length > 0 ? { attachments: preparedImages.attachments } : {}),
    ...(target.delivery ? { delivery: target.delivery } : {}),
    callerKeepsText: true
  })
  // The chat's own send is still out: the notes wait, as its composer would.
  if (!sent) {
    return { status: 'not-ready', code: 'session-send-refused' }
  }
  const outcome = await sent.outcome
  return outcome === 'recorded'
    ? { status: 'sent' }
    : outcome === 'unconfirmed'
      ? { status: 'unconfirmed', code: 'runtime-unverifiable' }
      : { status: 'not-writable', code: 'session-send-refused' }
}
