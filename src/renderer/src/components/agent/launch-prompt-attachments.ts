import { replaceImageReferences } from '#shared/native-chat/attachments/native-chat-image-reference'
import { formatNativeChatFileReference } from '#shared/native-chat/input/composer/agent-image-paste'
import { shallow } from '@/store/shallow'
import { useAppStore } from '@/store'
import { stageClientFilesForAgent } from '@/runtime/files/imports/agent-file-staging'
import {
  resolveNativeChatAgentStagingTarget,
  resolveNativeChatAttachmentOwnerForWorktree,
  type NativeChatStructuredAttachmentSession
} from '@/store/native-chat/attachments/native-chat-attachment-owner'
import { currentDraftScope } from '@/store/native-chat/drafts/native-chat-launch-draft-source'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { rewriteUploadedStagedInput } from '@/store/native-chat/drafts/native-chat-staged-upload-failure'
import type { NativeChatComposerImageAttachment } from '@/store/native-chat/attachments/native-chat-image-attachment'
import {
  nativeChatAttachmentOwnerChangedNotice,
  nativeChatLocalAttachmentUnsupportedNotice,
  nativeChatAttachFailedNotice
} from '../native-chat/attachments/intake/native-chat-attachment-notices'
import { basename } from '@/lib/path'

type Input = { text: string; attachments: readonly NativeChatComposerImageAttachment[] }

export function launchPromptText({ text, attachments }: Input): string {
  const paths = new Map(attachments.map(({ id, path }) => [id, path]))
  const referenced = new Set<string>()
  const prompt = replaceImageReferences(text, (id) => {
    referenced.add(id)
    const path = paths.get(id)
    return path ? formatNativeChatFileReference(path) : ''
  })
  const remaining = attachments
    .filter(({ id }) => !referenced.has(id))
    .map(({ path }) => formatNativeChatFileReference(path))
  return [prompt, ...remaining].filter(Boolean).join('\n')
}

/** Where a launch's files wait. Long pastes stay inline where files can't be uploaded: from a browser,
 *  or with no workspace on that machine to put them in. */
export function launchPromptFileStaging(
  runtimeEnvironmentId: string | null,
  scopeKey: string,
  worktreeId: string | undefined
): Omit<NativeChatStructuredAttachmentSession, 'sessionId' | 'runtimeEnvironmentId'> {
  if (!runtimeEnvironmentId) {
    return {}
  }
  return isWebClientLocation() || !worktreeId
    ? { sessionPending: true, sessionPendingNotice: nativeChatLocalAttachmentUnsupportedNotice() }
    : { attachmentStagingScope: currentDraftScope(scopeKey) }
}

// A launch has no session yet. Its source workspace can already receive terminal drops.
export async function uploadLaunchPromptFiles(
  input: Input,
  paths: string[],
  worktreeId: string | undefined,
  environmentId: string | null,
  current: () => boolean
): Promise<Input> {
  const resolve = () => {
    const owner =
      worktreeId && resolveNativeChatAttachmentOwnerForWorktree(useAppStore.getState(), worktreeId)
    return owner && owner.kind === 'remote' && owner.staging?.environmentId === environmentId
      ? resolveNativeChatAgentStagingTarget(owner.staging)
      : null
  }
  const target = resolve()
  if (!target) {
    throw new Error(nativeChatLocalAttachmentUnsupportedNotice())
  }
  const assertCurrent = () => {
    if (!current() || !shallow(resolve(), target)) {
      throw new Error(nativeChatAttachmentOwnerChangedNotice())
    }
  }
  assertCurrent()
  const result = await stageClientFilesForAgent(target, paths, assertCurrent)
  assertCurrent()
  const uploaded = new Map(result.staged.map(({ sourcePath, hostPath }) => [sourcePath, hostPath]))
  const missing = paths.filter((path) => !uploaded.has(path))
  if (missing.length) {
    throw new Error(
      nativeChatAttachFailedNotice(
        missing.map((path) => basename(path)),
        result.failed[0]?.reason
      )
    )
  }
  return rewriteUploadedStagedInput(input, uploaded)
}
