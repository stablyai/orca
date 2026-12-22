import {
  restoredDraftPaths,
  addRestoredNativeChatDraftImages
} from './native-chat-staged-upload-queue'
import {
  projectAgentReferences,
  promptHasAgentReferences
} from '../composer/pickers/native-chat-agent-reference-send'
import { AGENT_SESSION_AUDIO_UPLOADS_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  isNativeChatStagedFileInScope,
  stageNativeChatDraftFile,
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
import type { StoredNativeChatComposerDraft } from './native-chat-composer-draft-storage'
import { structuredAgentSessionIdOfDraftScope } from './native-chat-draft-scope'
import {
  CODEX_AUDIO_FILE,
  isAgentSessionAttachmentStorePath
} from '../../../../../shared/agent-session/agent-session-attachments'
import {
  isAbsoluteChatPath,
  nativeChatAttachmentSpans,
  type ChatAttachmentSpan
} from '../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { formatNativeChatFileReference } from '../../../../../shared/native-chat/input/composer/agent-image-paste'

function audioDocument(
  paragraphs: JSONContent[],
  sessionId?: string,
  agentTokenFor?: (node: JSONContent) => string | undefined
) {
  const pills = new Map<number, 'picked' | 'restored'>()
  let source = ''
  for (const [index, paragraph] of paragraphs.entries()) {
    if (index) {
      source += '\n'
    }
    if (!Array.isArray(paragraph?.content)) {
      continue
    }
    for (const node of paragraph.content) {
      if (!node) {
        continue
      }
      const { path, token, audioSession, pickedFile } = node.attrs ?? {}
      if (
        node.type === FILE_REFERENCE_NODE &&
        typeof path === 'string' &&
        CODEX_AUDIO_FILE.test(path) &&
        token === formatNativeChatFileReference(path)
      ) {
        if (pickedFile === true) {
          pills.set(source.length, 'picked')
        } else if (sessionId && audioSession === sessionId) {
          pills.set(source.length, 'restored')
        }
      }
      source += agentTokenFor?.(node) ?? promptLeafString(node.type, node.attrs, node.text)
    }
  }
  return { source, pills }
}

// A previous send can still hold a lease on the same path. Only this draft's pills count.
export function pickedAudioFiles(
  document: JSONContent | undefined,
  text: string,
  sessionId?: string
) {
  const picked: ChatAttachmentSpan[] = []
  const restored: ChatAttachmentSpan[] = []
  if (!Array.isArray(document?.content) || !text.includes('@')) {
    return { picked, restored }
  }
  let audio = audioDocument(document.content, sessionId)
  if (audio.pills.size) {
    // Reply context can prefix the prompt and image markers can change its offsets.
    const spans = (value: string) =>
      nativeChatAttachmentSpans(value, (path) => CODEX_AUDIO_FILE.test(path))
    // Agent routing notes repeat the labels, including any paths inside them.
    let projectedBody: string | undefined
    if (audio.source !== text && promptHasAgentReferences(document)) {
      const { body, notes, agentTokenFor } = projectAgentReferences(audio.source, document)
      const suffix = `\n\n${notes.join('\n')}`
      if (notes.length) {
        if (!text.endsWith(suffix)) {
          return { picked, restored }
        }
        audio = audioDocument(document.content, sessionId, agentTokenFor)
        projectedBody = body
        text = text.slice(0, -suffix.length)
      }
    }
    const originals = spans(audio.source)
    if (projectedBody !== undefined && projectedBody !== audio.source) {
      const projected = spans(projectedBody)
      if (
        projected.length !== originals.length ||
        projected.some((span, index) => span.token !== originals[index].token)
      ) {
        return { picked, restored }
      }
    }
    const sent = spans(text)
    for (const original of originals.toReversed()) {
      const span = sent.pop()
      if (!span || span.token !== original.token) {
        continue
      }
      const kind = audio.pills.get(original.start)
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

// A saved document alone is not a file grant. Keep the original staging scope separately.
function savedDraftAudio(scope: string, draft: StoredNativeChatComposerDraft) {
  const prior = draft.stagedAudio
  if (
    !structuredAgentSessionIdOfDraftScope(scope) ||
    !draft.document ||
    (!prior && !hasNativeChatStagedFiles(scope))
  ) {
    return []
  }
  const held = new Set(prior?.scope === scope ? prior.paths : [])
  return pickedAudioFiles(draft.document, draft.text)
    .picked.map((span) => span.path)
    .filter(
      (path) =>
        isAbsoluteChatPath(path) &&
        !isAgentSessionAttachmentStorePath(path) &&
        (held.has(path) || isNativeChatStagedFileInScope(scope, path))
    )
}

export function restoreDraftAudio(scope: string, draft: StoredNativeChatComposerDraft) {
  if (draft.stagedAudio?.scope === scope) {
    const paths = savedDraftAudio(scope, draft)
    addRestoredNativeChatDraftImages(scope, paths)
    for (const path of paths) {
      stageNativeChatDraftFile(scope, path)
    }
  }
}

export function checkDraftAudio(
  scope: string,
  picked: readonly ChatAttachmentSpan[]
): Promise<boolean> | undefined {
  const restored = restoredDraftPaths.get(scope)
  const paths = new Set<string>()
  for (const { path } of picked) {
    if (!isNativeChatStagedFileInScope(scope, path)) {
      return Promise.resolve(false)
    }
    if (restored?.has(path)) {
      paths.add(path)
    }
  }
  if (!paths.size) {
    return undefined
  }
  return import('@/lib/files/access/local-file-access')
    .then(async ({ userNamedFileAccess }) => {
      for (const filePath of paths) {
        const info = await window.api.fs.stat({ filePath, access: userNamedFileAccess() })
        if (info.isDirectory) {
          return false
        }
      }
      return true
    })
    .catch(() => false)
}

export function withDraftAudio<T extends StoredNativeChatComposerDraft>(scope: string, record: T) {
  const { stagedAudio: _previous, ...rest } = record
  const paths = savedDraftAudio(scope, record)
  return paths.length ? { ...rest, stagedAudio: { scope, paths } } : rest
}

export function captureComposerFiles(
  scope: string,
  document: JSONContent | undefined,
  input: NativeChatStagedInput,
  session: { sessionId: string; runtimeEnvironmentId: string | null; worktreeId?: string },
  codexAudio: boolean,
  audio = pickedAudioFiles(document, input.text, session.sessionId)
) {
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
  prepare.committedAudio = staged.committedAudio
  prepare.pickedAudio = audio.picked
  prepare.restoredAudio = audio.restored
  return { prepare, release: staged.release }
}
