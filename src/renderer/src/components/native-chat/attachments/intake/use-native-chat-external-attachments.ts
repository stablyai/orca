import { hasNativeChatPendingAttachment } from '@/store/native-chat/attachments/native-chat-pending-attachment-scopes'
import { runtimeEnvironmentById } from '@/runtime/hosts/runtime-environment-catalog-index'
import { getConnectionIdForWorktreeCopy } from '@/lib/workspace/ownership/connection-owner-resolution'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { isDrvfsLinuxPath } from '#shared/file-access/wsl-paths'
import {
  stripWin32LongPathPrefix,
  wslDistroWindowsPathAccess,
  type WindowsPathAccess
} from '#shared/file-access/windows-path-access'
import {
  isAgentConvertibleImagePath,
  isAgentInlineImagePath
} from '#shared/native-chat/input/composer/agent-inline-image-types'
import { isWindowsDesktopClient } from '@/lib/files/os-open/windows-path-access'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { captureNativeChatEditDraftDestination } from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import {
  BOT_ITEM_COMMENT_DRAFT_SCOPE_PREFIX,
  nativeChatDraftScopeSupportsStagedRemoteUploads
} from '@/store/native-chat/drafts/native-chat-draft-scope'
import { useCallback, useLayoutEffect, useRef } from 'react'
import { useAppStore } from '@/store/index'
import { NATIVE_FILE_DROP_MAX_PATHS } from '#shared/file-import/native-file-drop'
import {
  isSameComposerWorkspace,
  nativeChatAttachmentOwnerUnchanged,
  type ComposerWorkspace,
  type NativeChatAttachmentFocusOptions,
  type NativeChatResolvedPathOptions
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
  structuredChatTabRunsLocally,
  type NativeChatAttachmentOwner,
  type NativeChatStructuredAttachmentSession
} from '@/store/native-chat/attachments/native-chat-attachment-owner'
import {
  attachNativeChatSessionAttachmentPaths,
  attachNativeChatStagedAgentPaths,
  reserveNativeChatAttachmentChips,
  type NativeChatPendingAttachmentChips,
  type NativeChatReservedAttachment
} from './native-chat-session-attachment-drop'
import { releaseBrowserAttachmentFiles } from '@/lib/files/drop/browser-attachment-files'
import { attachNativeChatLocalAttachmentPaths } from './native-chat-local-attachment-drop'
import { attachConvertingImages } from './native-chat-image-conversion'
import { useNativeChatPaneMountedRef } from '../../pane/ownership/native-chat-pane-lifetime'
import { chatWorkspaceByTabId as findTerminalTabWorktreeId } from '../../../../lib/agent-session/tab-identity/structured-chat-tab-index'
import type {
  CapturedNativeChatDrop,
  CapturedNativeChatDropOptions
} from './native-chat-pane-file-drop'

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
  setNotice: (notice: string | null, errorText?: string, mode?: 'if-empty') => void
}

function wslChatAccess(owner: NativeChatAttachmentOwner, worktreeId: string | null) {
  if (owner.kind !== 'runtime-session' || !worktreeId || !isWindowsDesktopClient()) {
    return null
  }
  const hostId = toRuntimeExecutionHostId(owner.environmentId)
  // File checks and IME insertion can outlive the original workspace or distro.
  const currentDistro = () => {
    const state = useAppStore.getState()
    const deployment = runtimeEnvironmentById(
      state.runtimeEnvironments,
      owner.environmentId
    )?.orcadDeployment
    return deployment?.kind === 'wsl' &&
      getConnectionIdForWorktreeCopy(state, worktreeId, hostId) === null
      ? deployment.distro.trim()
      : null
  }
  const distro = currentDistro()
  return distro
    ? { access: wslDistroWindowsPathAccess(distro), isCurrent: () => currentDistro() === distro }
    : null
}

function isDriveDocument(path: string): boolean {
  return (
    /^[a-z]:[\\/]/i.test(stripWin32LongPathPrefix(path)) &&
    !isAgentInlineImagePath(path) &&
    !isAgentConvertibleImagePath(path)
  )
}

function resolveDriveAttachments(
  picked: NativeChatReservedAttachment[],
  access: WindowsPathAccess,
  chips: NativeChatPendingAttachmentChips
): NativeChatReservedAttachment[] {
  const candidates = new Map<string, string>()
  for (const { path } of picked) {
    const linux = access.fromWindows(path)
    if (linux && isDrvfsLinuxPath(linux)) {
      candidates.set(path, linux)
    } else if (isDriveDocument(path)) {
      candidates.set(path, stripWin32LongPathPrefix(path))
    }
  }
  if (!candidates.size) {
    return picked
  }
  const drives = withTimeout<Record<string, string>>(
    window.api.wsl.resolveDriveMountPaths(access.wslDistro, [...candidates.values()]),
    10_000,
    {}
  )
  const has = chips.has ?? hasNativeChatPendingAttachment
  return picked.map((entry) => {
    const source = candidates.get(entry.path)
    if (!source) {
      return entry
    }
    const resolved = drives.then((paths) => (has(entry.chipId) ? paths[source] : undefined))
    return source.startsWith('/')
      ? { ...entry, drive: resolved }
      : { ...entry, mountedPath: resolved }
  })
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
  // Read the current pane through a ref after awaits; closure-based lookup would compare the original workspace to itself.
  const workspaceRef = useRef<ComposerWorkspace>({
    structuredWorktreeId,
    terminalTabId,
    structuredSession
  })
  const pendingChipsRef = useRef(pendingChips)
  useLayoutEffect(() => {
    disabledRef.current = disabled
    workspaceRef.current = { structuredWorktreeId, terminalTabId, structuredSession }
    pendingChipsRef.current = pendingChips
  }, [disabled, pendingChips, structuredSession, structuredWorktreeId, terminalTabId])

  const resolveAttachmentOwner = useCallback((): NativeChatAttachmentOwner => {
    const { structuredWorktreeId, structuredSession, terminalTabId } = workspaceRef.current
    if (structuredSession?.attachmentStagingScope) {
      return {
        kind: 'local',
        structuredSessionId: structuredSession.sessionId,
        stagingScope: structuredSession.attachmentStagingScope
      }
    }
    if (
      (structuredSession?.runtimeEnvironmentId || structuredSession?.runtime === 'remote') &&
      structuredSession.sessionPending
    ) {
      return { kind: 'not-ready', notice: structuredSession.sessionPendingNotice }
    }
    if (structuredWorktreeId && structuredSession?.runtimeEnvironmentId) {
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
      // Question answers (no draft) and item comments take stored attachments.
      const distro =
        draftScopeKey && !draftScopeKey.startsWith(BOT_ITEM_COMMENT_DRAFT_SCOPE_PREFIX)
          ? wslChatAccess(owner, capturedWorktreeId)
          : null
      const sameOwner = (): boolean => {
        const current = resolveAttachmentOwner()
        // A file picked during launch can finish reading after the same chat opens.
        if (owner.kind === 'local' && owner.stagingScope && current.kind === 'runtime-session') {
          return (
            owner.stagingScope === draftScopeKey && owner.structuredSessionId === current.sessionId
          )
        }
        return nativeChatAttachmentOwnerUnchanged(owner, current)
      }
      const ownerStillCurrent = (): boolean =>
        (destination ? destination.active : destinationIsCurrent()) &&
        isSameComposerWorkspace(capturedWorkspace, workspaceRef.current) &&
        capturedWorktreeId === currentWorktreeId() &&
        sameOwner()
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
      const localChat = owner.kind === 'local' && Boolean(owner.structuredSessionId)
      const run = (
        picked: NativeChatReservedAttachment[],
        alreadyStoredChatImagePaths?: ReadonlySet<string>
      ): Promise<void> => {
        const wsl =
          distro &&
          picked.some(({ path }) => distro.access.fromWindows(path) || isDriveDocument(path))
            ? distro
            : null
        const current = wsl ? () => ownerStillCurrent() && wsl.isCurrent() : ownerStillCurrent
        const sources = wsl ? resolveDriveAttachments(picked, wsl.access, chips) : picked
        return attachConvertingImages(sources, {
          claimedPaths,
          wsl: wsl?.access,
          destination:
            owner.kind === 'remote' || (owner.kind === 'runtime-session' && !stagedRemote)
              ? 'temp'
              : localChat
                ? 'chat-store'
                : 'paste-folder',
          isAbandoned: sources === picked ? abandoned : () => abandoned() || !current(),
          attach: (reserved, report) => {
            const common = {
              chips,
              options,
              isAbandoned: abandoned,
              setNotice: report,
              ownerStillCurrent: current
            }
            if (owner.kind === 'runtime-session' && !stagedRemote && !wsl) {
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
              wsl: wsl?.access,
              claimedPaths,
              alreadyStoredChatImagePaths,
              attachResolvedPaths,
              restoreUploadNotice: (notice) => setNotice(notice, undefined, 'if-empty'),
              ...common
            })
          },
          setNotice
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
        preparationConsumer: localChat ? ('local-chat' as const) : ('agent' as const)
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
      const attach = async (
        paths: string[],
        dropOptions?: CapturedNativeChatDropOptions
      ): Promise<void> => {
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
        if (reserved.length === 1) {
          dropOptions?.onImageReserved?.(reserved[0].chipId)
        }
        if (reserved.length && options?.focus !== false) {
          insertion?.focusIfUnchanged()
        }
        insertion?.dispose()
        await intake.run(
          reserved,
          dropOptions?.storedChatImagePaths?.length
            ? new Set(dropOptions.storedChatImagePaths)
            : undefined
        )
      }
      // Deferred operations own their files until they apply or cancel.
      const deliver: CapturedNativeChatDrop = (paths, dropOptions) =>
        attach(paths, dropOptions).finally(() => {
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
          return intake.run(reserved)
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
