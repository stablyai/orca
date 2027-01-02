import type { AttachmentInsertion } from '../../composer/editor/native-chat-composer-input'
import { resolveContinuedRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { translate } from '@/i18n/i18n'
import type {
  NativeChatAttachmentOwner,
  NativeChatStructuredAttachmentSession
} from '@/store/native-chat/attachments/native-chat-attachment-owner'

export type NativeChatAttachmentFocusOptions = {
  focus?: boolean
  /** Runs for each file that really attached; read only by an intake as it is captured. */
  onAttached?: () => void
}

type NativeChatResolvedPathOperation = {
  apply: (
    insertReferences:
      | ((paths: string[], placements?: AttachmentInsertion[], staged?: boolean) => void)
      | null
  ) => boolean
  cancel: () => void
}

export type NativeChatResolvedPathOptions = NativeChatAttachmentFocusOptions & {
  operation?: NativeChatResolvedPathOperation
  /** A sibling upload may fail while this insertion waits for IME composition. */
  preserveUploadNotice?: () => boolean
  /** Revalidates the destination without granting workspace-file provenance. */
  destinationIsCurrent?: () => boolean
  /** Revalidates internal path ownership when an IME-delayed attachment is applied. */
  targetOwnerIsCurrent?: () => boolean
}

export function nativeChatWorkspaceAttachmentMismatchNotice(): string {
  return translate(
    'components.native-chat.composer.workspaceAttachmentMismatch',
    'Files can only be attached to their source workspace.'
  )
}

/** Unknown ownership cannot prove an attachment still targets the captured destination. */
export function nativeChatAttachmentOwnerUnchanged(
  captured: NativeChatAttachmentOwner,
  current: NativeChatAttachmentOwner
): boolean {
  if (captured.kind === 'runtime-session' && current.kind === 'runtime-session') {
    return (
      captured.environmentId === current.environmentId &&
      captured.sessionId === current.sessionId &&
      resolveContinuedRuntimeEnvironmentRevision(
        captured.environmentId,
        captured.pairingRevision
      ) === current.pairingRevision
    )
  }
  if (captured.kind === 'remote' && current.kind === 'remote') {
    // Why: a file saved on one server or worktree is unreadable from another.
    return (
      captured.clipboardImageEnvironmentId === current.clipboardImageEnvironmentId &&
      captured.staging?.environmentId === current.staging?.environmentId &&
      captured.staging?.worktreeId === current.staging?.worktreeId &&
      captured.staging?.executionHostId === current.staging?.executionHostId
    )
  }
  return captured.kind === current.kind && captured.kind !== 'not-ready'
}

export type ComposerWorkspace = {
  structuredWorktreeId?: string
  terminalTabId: string
  structuredSession?: NativeChatStructuredAttachmentSession
}

export function isSameComposerWorkspace(
  captured: ComposerWorkspace,
  current: ComposerWorkspace
): boolean {
  return (
    captured.structuredWorktreeId === current.structuredWorktreeId &&
    captured.terminalTabId === current.terminalTabId &&
    captured.structuredSession?.sessionId === current.structuredSession?.sessionId &&
    captured.structuredSession?.runtimeEnvironmentId ===
      current.structuredSession?.runtimeEnvironmentId
  )
}
