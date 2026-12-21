import { AGENT_SESSION_AUDIO_UPLOADS_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  hasNativeChatStagedFiles,
  hasRestoredNativeChatDraftPaths,
  captureNativeChatStagedInput
} from './native-chat-draft-attachment-staging'
import type { NativeChatStagedInput } from './native-chat-draft-attachment-staging'
import type { StructuredAgentSessionAttachmentPreparation } from '../session/structured/delivery/structured-agent-session-send-slot'
import type { JSONContent } from '@tiptap/react'
import {
  FILE_REFERENCE_NODE,
  promptLeafString
} from '../composer/editor/native-chat-prompt-document-text'
import { CODEX_AUDIO_FILE } from '../../../../../shared/agent-session/agent-session-attachments'
import {
  nativeChatAttachmentSpans,
  type ChatAttachmentSpan
} from '../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { formatNativeChatFileReference } from '../../../../../shared/native-chat/input/composer/agent-image-paste'

// A previous send can still hold a lease on the same path. Only this draft's pills count.
export function pickedAudioFiles(
  document: JSONContent | undefined,
  text: string,
  sessionId?: string
) {
  const picked: ChatAttachmentSpan[] = []
  const restored: ChatAttachmentSpan[] = []
  if (!document || !text.includes('@')) {
    return { picked, restored }
  }
  const pills = new Map<number, 'picked' | 'restored'>()
  let source = ''
  for (const [index, paragraph] of (document.content ?? []).entries()) {
    if (index) {
      source += '\n'
    }
    for (const node of paragraph.content ?? []) {
      const { path, token, audioSession, pickedFile } = node.attrs ?? {}
      if (
        node.type === FILE_REFERENCE_NODE &&
        typeof path === 'string' &&
        CODEX_AUDIO_FILE.test(path) &&
        token === formatNativeChatFileReference(path)
      ) {
        if (pickedFile) {
          pills.set(source.length, 'picked')
        } else if (sessionId && audioSession === sessionId) {
          pills.set(source.length, 'restored')
        }
      }
      source += promptLeafString(node.type, node.attrs, node.text)
    }
  }
  if (pills.size) {
    // Reply context can prefix the prompt and image markers can change its offsets.
    const spans = (value: string) =>
      nativeChatAttachmentSpans(value, (path) => CODEX_AUDIO_FILE.test(path))
    const sent = spans(text)
    for (const original of spans(source).toReversed()) {
      const span = sent.pop()
      if (!span || span.token !== original.token) {
        continue
      }
      const kind = pills.get(original.start)
      if (kind === 'picked') {
        picked.push(span)
      }
      if (kind === 'restored') {
        restored.push(span)
      }
    }
  }
  return { picked: picked.toReversed(), restored: restored.toReversed() }
}

export function captureComposerFiles(
  scope: string,
  document: JSONContent | undefined,
  input: NativeChatStagedInput,
  session: { sessionId: string; runtimeEnvironmentId: string | null; worktreeId?: string },
  codexAudio: boolean
) {
  const audio = pickedAudioFiles(document, input.text, session.sessionId)
  if (
    !audio.restored.length &&
    !hasNativeChatStagedFiles(scope) &&
    !(session.runtimeEnvironmentId && hasRestoredNativeChatDraftPaths(scope))
  ) {
    return undefined
  }
  const staged = captureNativeChatStagedInput(scope, input, audio.picked)
  const prepare: StructuredAgentSessionAttachmentPreparation = async (message, _, controls) => {
    let restore = codexAudio && audio.restored.length > 0
    if (restore && session.runtimeEnvironmentId) {
      const { structuredAgentSessionHostSupports } =
        await import('@/runtime/native-chat/host-capabilities/structured-agent-session-host-support')
      restore = await structuredAgentSessionHostSupports(
        { kind: 'environment', environmentId: session.runtimeEnvironmentId },
        AGENT_SESSION_AUDIO_UPLOADS_RUNTIME_CAPABILITY
      )
    }
    return staged.prepare(restore ? { ...message, audioRefs: audio.restored } : message, session, {
      ...controls,
      codexAudio
    })
  }
  prepare.pickedAudio = audio.picked
  prepare.restoredAudio = audio.restored
  return { prepare, release: staged.release }
}
