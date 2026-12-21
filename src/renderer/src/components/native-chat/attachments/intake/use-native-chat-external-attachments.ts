import { captureNativeChatEditDraftDestination } from '../../drafts/native-chat-composer-draft-memory'
import { nativeChatDraftScopeSupportsStagedRemoteUploads } from '../../drafts/native-chat-draft-scope'
import { useCallback, useLayoutEffect, useRef } from 'react'
import { useAppStore } from '@/store/index'
import { NATIVE_FILE_DROP_MAX_PATHS } from '../../../../../../shared/file-import/native-file-drop'
import {
  isSameComposerWorkspace,
  nativeChatAttachmentOwnerUnchanged
} from '../uploads/native-chat-resolved-path-ownership'
import type {
  ComposerWorkspace,
  NativeChatAttachmentFocusOptions,
  NativeChatResolvedPathOptions
} from '../uploads/native-chat-resolved-path-ownership'
import {
  reportNativeChatDropComposerClosed,
  nativeChatAttachmentOwnerChangedNotice,
  nativeChatTooManyAttachmentsNotice,
  nativeChatWorktreeNotReadyNotice,
  nativeChatLocalAttachmentUnsupportedNotice
} from './native-chat-attachment-notices'
import {
  resolveNativeChatAttachmentOwner,
  resolveNativeChatAttachmentOwnerForWorktree,
  resolveNativeChatRuntimeSessionAttachmentOwner,
  structuredChatTabRunsLocally
} from '../uploads/native-chat-attachment-owner'
import type {
  NativeChatAttachmentOwner,
  NativeChatStructuredAttachmentSession
} from '../uploads/native-chat-attachment-owner'
import {
  attachNativeChatSessionAttachmentPaths,
  attachNativeChatStagedAgentPaths,
  reserveNativeChatAttachmentChips
} from './native-chat-session-attachment-drop'
import type {
  NativeChatPendingAttachmentChips,
  NativeChatReservedAttachment
} from './native-chat-session-attachment-drop'
import { releaseBrowserAttachmentFiles } from '@/lib/files/drop/browser-attachment-files'
import { attachNativeChatLocalAttachmentPaths } from './native-chat-local-attachment-drop'
import { attachConvertingImages } from './native-chat-image-conversion'
import { useNativeChatPaneMountedRef } from '../../pane/ownership/native-chat-pane-lifetime'
import { chatWorkspaceByTabId as findTerminalTabWorktreeId } from '../../../../lib/agent-session/tab-identity/structured-chat-tab-index'
import type { CapturedNativeChatDrop } from './native-chat-pane-file-drop'

export type UseNativeChatExternalAttachmentsArgs = {
  terminalTabId: string
  draftScopeKey?: string
  structuredWorktreeId?: string
  /** The structured chat behind this composer; decides where its uploads are stored. */
  structuredSession?: NativeChatStructuredAttachmentSession
  /** Recheck disabled state after awaits so late uploads cannot attach to a guarded composer. */
  disabled: boolean
  attachResolvedPaths: (
    paths: string[],
    connectionId?: string | null,
    options?: NativeChatResolvedPathOptions
  ) => void
  /** Chips shown while a file uploads, so Send waits for it. */
  pendingChips: NativeChatPendingAttachmentChips
  setNotice: (notice: string | null) => void
}

/** Upload client-local files to the owning agent’s store or its worktree's .orca/drops before referencing them. */
export function useNativeChatExternalAttachments({
  terminalTabId,
  draftScopeKey,
  structuredWorktreeId,
  structuredSession,
  disabled,
  attachResolvedPaths,
  pendingChips,
  setNotice
}: UseNativeChatExternalAttachmentsArgs): {
  attachExternalPaths: (paths: string[], options?: NativeChatAttachmentFocusOptions) => void
  resolveAttachmentOwner: () => NativeChatAttachmentOwner
  captureExternalDrop: (
    destinationIsCurrent?: () => boolean,
    options?: NativeChatAttachmentFocusOptions
  ) => CapturedNativeChatDrop
  captureReservedAttachments: (
    destinationIsCurrent?: () => boolean,
    options?: NativeChatAttachmentFocusOptions
  ) => (reserved: NativeChatReservedAttachment[]) => Promise<void>
} {
  const mountedRef = useNativeChatPaneMountedRef()
  const disabledRef = useRef(disabled)
  useLayoutEffect(() => {
    disabledRef.current = disabled
  }, [disabled])

  // Read the current pane through a ref after awaits; closure-based lookup would compare the original workspace to itself.
  const workspaceRef = useRef<ComposerWorkspace>({
    structuredWorktreeId,
    terminalTabId,
    structuredSession
  })
  useLayoutEffect(() => {
    workspaceRef.current = { structuredWorktreeId, terminalTabId, structuredSession }
  }, [structuredSession, structuredWorktreeId, terminalTabId])
  const pendingChipsRef = useRef(pendingChips)
  useLayoutEffect(() => {
    pendingChipsRef.current = pendingChips
  }, [pendingChips])

  const resolveAttachmentOwner = useCallback((): NativeChatAttachmentOwner => {
    const { structuredWorktreeId, structuredSession, terminalTabId } = workspaceRef.current
    if (structuredSession?.attachmentStagingScope) {
      return {
        kind: 'local',
        structuredSessionId: structuredSession.sessionId,
        stagingScope: structuredSession.attachmentStagingScope
      }
    }
    if (structuredWorktreeId && structuredSession?.runtimeEnvironmentId) {
      if (structuredSession.sessionPending) {
        return { kind: 'not-ready', notice: structuredSession.sessionPendingNotice }
      }
      return resolveNativeChatRuntimeSessionAttachmentOwner({
        sessionId: structuredSession.sessionId,
        runtimeEnvironmentId: structuredSession.runtimeEnvironmentId
      })
    }
    if (!structuredWorktreeId) {
      return resolveNativeChatAttachmentOwner(useAppStore.getState(), terminalTabId)
    }
    const state = useAppStore.getState()
    const owner = resolveNativeChatAttachmentOwnerForWorktree(state, structuredWorktreeId)
    // A local chat saves into Orca's chat store, so it need not wait for its new worktree's listing.
    return structuredSession &&
      (owner.kind === 'local' ||
        (owner.kind === 'not-ready' &&
          structuredChatTabRunsLocally(state, structuredWorktreeId, structuredSession.sessionId)))
      ? { kind: 'local', structuredSessionId: structuredSession.sessionId }
      : owner
  }, [])

  // Captures one intake's owner, destination and chips; its checks and work run against them later.
  const captureIntake = useCallback(
    (destinationIsCurrent: () => boolean, options?: NativeChatAttachmentFocusOptions) => {
      const destination = draftScopeKey
        ? captureNativeChatEditDraftDestination(draftScopeKey)
        : undefined
      const abandoned = (): boolean => (destination ? !destination.active : disabledRef.current)
      const owner = resolveAttachmentOwner()
      const chips = pendingChipsRef.current
      const capturedWorkspace = workspaceRef.current
      const currentWorktreeId = (): string | null =>
        workspaceRef.current.structuredWorktreeId ??
        findTerminalTabWorktreeId(
          useAppStore.getState().tabsByWorktree,
          workspaceRef.current.terminalTabId
        )
      const capturedWorktreeId = currentWorktreeId()
      const ownerStillCurrent = (): boolean =>
        (destination ? destination.active : destinationIsCurrent()) &&
        isSameComposerWorkspace(capturedWorkspace, workspaceRef.current) &&
        capturedWorktreeId === currentWorktreeId() &&
        nativeChatAttachmentOwnerUnchanged(owner, resolveAttachmentOwner())
      const refusal = (count: number): string | null => {
        if (destination ? !destination.active : !destinationIsCurrent()) {
          return nativeChatAttachmentOwnerChangedNotice()
        }
        if (owner.kind === 'not-ready') {
          return owner.notice ?? nativeChatWorktreeNotReadyNotice()
        }
        if (owner.kind === 'remote' && !owner.staging) {
          return nativeChatLocalAttachmentUnsupportedNotice()
        }
        // The picker shares the drop limit without partially attaching a batch.
        if (count > NATIVE_FILE_DROP_MAX_PATHS) {
          return nativeChatTooManyAttachmentsNotice()
        }
        return ownerStillCurrent() ? null : nativeChatAttachmentOwnerChangedNotice()
      }
      const claimedPaths = new Set<string>()
      const stagedRemote =
        owner.kind === 'runtime-session' &&
        draftScopeKey !== undefined &&
        nativeChatDraftScopeSupportsStagedRemoteUploads(draftScopeKey)
      const run = (picked: NativeChatReservedAttachment[]): Promise<void> =>
        attachConvertingImages(picked, {
          destination:
            owner.kind === 'remote' || (owner.kind === 'runtime-session' && !stagedRemote)
              ? 'temp'
              : owner.kind === 'local' && owner.structuredSessionId
                ? 'chat-store'
                : 'paste-folder',
          isAbandoned: abandoned,
          attach: dispatch,
          setNotice
        })
      const dispatch = async (
        reserved: NativeChatReservedAttachment[],
        setNotice: (notice: string | null) => void
      ): Promise<void> => {
        const common = { chips, options, isAbandoned: abandoned, ownerStillCurrent, setNotice }
        if (owner.kind === 'runtime-session' && !stagedRemote) {
          return attachNativeChatSessionAttachmentPaths({ pending: reserved, owner, ...common })
        }
        if (owner.kind === 'remote' && owner.staging) {
          return attachNativeChatStagedAgentPaths({
            pending: reserved,
            staging: owner.staging,
            ...common
          })
        }
        return attachNativeChatLocalAttachmentPaths({
          reserved,
          owner,
          draftScopeKey,
          claimedPaths,
          attachResolvedPaths,
          ...common
        })
      }
      return {
        chips,
        abandoned,
        admitted: destination !== undefined,
        refusal,
        run,
        // Staged files live on the agent's host, so a remote terminal may take them.
        serverOwned: owner.kind === 'remote',
        claimedPaths,
        preparationConsumer:
          owner.kind === 'local' && owner.structuredSessionId
            ? ('local-chat' as const)
            : ('agent' as const)
      }
    },
    [attachResolvedPaths, draftScopeKey, resolveAttachmentOwner, setNotice]
  )

  const captureExternalDrop = useCallback(
    (
      destinationIsCurrent: () => boolean = () => true,
      options?: NativeChatAttachmentFocusOptions
    ) => {
      const intake = captureIntake(destinationIsCurrent, options)
      const { chips, serverOwned } = intake
      const insertion = chips.captureInsertion?.()
      const attach = async (paths: string[]): Promise<void> => {
        if (paths.length === 0 || intake.abandoned()) {
          return
        }
        if (!intake.admitted && !mountedRef.current) {
          // The composer closed while the files were prepared (a pending chat starting replaces it): say so instead of losing them.
          reportNativeChatDropComposerClosed(paths)
          return
        }
        const notice = intake.refusal(paths.length)
        if (notice) {
          setNotice(notice)
          return
        }
        const reserved = reserveNativeChatAttachmentChips(chips, paths, serverOwned, insertion)
        if (reserved.length && options?.focus !== false) {
          insertion?.focusIfUnchanged()
        }
        insertion?.dispose()
        await intake.run(reserved)
      }
      // Deferred operations own their files until they apply or cancel.
      const deliver: CapturedNativeChatDrop = (paths) =>
        attach(paths).finally(() => {
          insertion?.dispose()
          releaseBrowserAttachmentFiles(paths.filter((path) => !intake.claimedPaths.has(path)))
        })
      deliver.insertion = insertion
      deliver.preparationConsumer = intake.preparationConsumer
      return deliver
    },
    [captureIntake, mountedRef, setNotice]
  )

  // Paste-reserved chips are admitted work and may finish after unmount; refusals must release them.
  const captureReservedAttachments = useCallback(
    (
      destinationIsCurrent: () => boolean = () => true,
      options?: NativeChatAttachmentFocusOptions
    ) => {
      const intake = captureIntake(destinationIsCurrent, options)
      return async (reserved: NativeChatReservedAttachment[]): Promise<void> => {
        if (reserved.length === 0) {
          return
        }
        const notice = intake.abandoned() ? '' : intake.refusal(reserved.length)
        if (notice === null) {
          await intake.run(reserved)
          return
        }
        reserved.forEach(({ chipId }) => intake.chips.drop(chipId))
        if (notice) {
          setNotice(notice)
        }
      }
    },
    [captureIntake, setNotice]
  )
  const attachExternalPaths = useCallback(
    (paths: string[], options?: NativeChatAttachmentFocusOptions): void => {
      if (!disabledRef.current && mountedRef.current && paths.length > 0) {
        void captureExternalDrop(undefined, options)(paths)
      } else {
        releaseBrowserAttachmentFiles(paths)
      }
    },
    [captureExternalDrop, mountedRef]
  )

  return {
    attachExternalPaths,
    captureExternalDrop,
    captureReservedAttachments,
    resolveAttachmentOwner
  }
}
