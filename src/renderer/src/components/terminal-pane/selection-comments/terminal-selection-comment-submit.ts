import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { PtyTransport } from '../pty-transport/pty-transport-types'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import {
  resolvePasteIngestHostPlatform,
  waitForAgentPasteEnterDelay
} from '@/lib/agent-session/messaging/paste/agent-paste-enter-delay'
import { remotePtyOwnerMachineForPtyId } from '@/runtime/hosted-terminals/identity/pty-owner-machine-platform'
import { recordTerminalUserInputForLeaf } from '../input/terminal-input-activity'
import {
  pasteTextIntoTerminalPane,
  protectedPanePasteOptions
} from '../input/paste/terminal-pane-paste-dispatch'
import { resolveTerminalPasteRuntime } from '../input/paste/terminal-paste-runtime'
import { isTerminalPanePasteTargetCurrent } from '../input/paste/terminal-paste-target-state'
import { formatTerminalSelectionComments } from './terminal-selection-comment-format'
import type { TerminalSelectionComment } from './terminal-selection-comment-model'
import {
  shouldAbortPendingCommentSubmitAfterPaste,
  type PendingCommentSubmitGuardSnapshot
} from './terminal-selection-comment-policy'
import {
  terminalSelectionCommentRuntime,
  type SubmittedCommentVersion,
  type TerminalSelectionCommentRuntime
} from './terminal-selection-comment-runtime'

type SubmitTerminalPaneLike = {
  id: number
  leafId: string
  terminal: {
    modes: { bracketedPasteMode: boolean }
    options: { ignoreBracketedPasteMode?: boolean }
    input: (data: string) => void
    paste: (text: string) => void
    focus: () => void
  }
}

type SubmitTerminalSelectionCommentsResult =
  | { status: 'empty' }
  | { status: 'aborted' }
  | { status: 'paste-failed' }
  | { status: 'submitted'; count: number }

type SubmitTerminalSelectionCommentsDeps = {
  pastePayload?: (payload: string, isTargetCurrent: () => boolean) => Promise<boolean>
  waitForEnterDelay?: (hostPlatform: NodeJS.Platform, pasteBytes: number) => Promise<void>
  isTargetStillMounted?: () => boolean
  recordInput?: () => void
}

type SubmitTerminalSelectionCommentsArgs = {
  comments: readonly TerminalSelectionComment[]
  hasTypedTerminalPromptText: boolean
  pane: SubmitTerminalPaneLike
  tabId: string
  worktreeId: string
  getManager: () => PaneManager | null
  getPaneTransports: () => Map<number, PtyTransport>
  readGuardSnapshot: () => PendingCommentSubmitGuardSnapshot
  onSubmitted: (submittedVersions: readonly SubmittedCommentVersion[]) => void
  shouldFocusAfterSubmit: () => boolean
  runtime?: TerminalSelectionCommentRuntime
  deps?: SubmitTerminalSelectionCommentsDeps
}

function isPreSubmitGuardBlocked(snapshot: PendingCommentSubmitGuardSnapshot): boolean {
  return (
    !snapshot.paneMounted ||
    !snapshot.isAgentForeground ||
    snapshot.isPtyLocked ||
    snapshot.agentWaitingOnPromptOrPermission ||
    snapshot.hasExternalModalOrOverlay
  )
}

function isSameSessionTarget(
  before: PendingCommentSubmitGuardSnapshot,
  after: PendingCommentSubmitGuardSnapshot
): boolean {
  return (
    after.paneMounted &&
    after.isAgentForeground &&
    after.paneKey === before.paneKey &&
    after.ptyId === before.ptyId &&
    after.providerSessionId === before.providerSessionId
  )
}

/** Pastes formatted pending comments safely into an agent terminal, waits for host ingest, and submits with Enter. */
export async function submitTerminalSelectionComments({
  comments,
  hasTypedTerminalPromptText,
  pane,
  tabId,
  worktreeId,
  getManager,
  getPaneTransports,
  readGuardSnapshot,
  onSubmitted,
  shouldFocusAfterSubmit,
  runtime = terminalSelectionCommentRuntime,
  deps
}: SubmitTerminalSelectionCommentsArgs): Promise<SubmitTerminalSelectionCommentsResult> {
  const payload = formatTerminalSelectionComments(comments, {
    appendToExistingPrompt: hasTypedTerminalPromptText
  })
  if (!payload) {
    return { status: 'empty' }
  }

  const before = readGuardSnapshot()
  if (isPreSubmitGuardBlocked(before)) {
    return { status: 'aborted' }
  }

  const versions: SubmittedCommentVersion[] = comments.map((item) => ({
    id: item.id,
    updatedAt: item.updatedAt
  }))
  const transport = getPaneTransports().get(pane.id)
  const ptyId = transport?.getPtyId() ?? before.ptyId
  const isTargetCurrent = (): boolean => {
    const mounted = deps?.isTargetStillMounted
      ? deps.isTargetStillMounted()
      : isTerminalPanePasteTargetCurrent({
          manager: getManager(),
          paneTransports: getPaneTransports(),
          paneId: pane.id,
          leafId: pane.leafId,
          transport,
          ptyId
        })
    return mounted && !shouldAbortPendingCommentSubmitAfterPaste(before, readGuardSnapshot())
  }

  const alreadyPasted =
    runtime.readMatchingPastedBatch(
      before.paneKey,
      { ptyId: before.ptyId, providerSessionId: before.providerSessionId },
      versions
    ) !== null

  if (!alreadyPasted) {
    let pasted = false
    if (deps?.pastePayload) {
      pasted = await deps.pastePayload(payload, isTargetCurrent)
    } else {
      const platform = getShortcutPlatform()
      const planOptions = protectedPanePasteOptions({
        platform,
        isWindowsClient: platform === 'win32',
        worktreeId,
        tabId,
        leafId: pane.leafId,
        transport
      })
      const pasteResult = await pasteTextIntoTerminalPane({
        planOptions,
        pane,
        text: payload,
        source: 'programmatic',
        ptyId,
        runtime: resolveTerminalPasteRuntime({
          platform,
          ptyId,
          transport
        }),
        transport,
        inputKind: 'driving',
        isTargetCurrent,
        canContinue: isTargetCurrent
      })
      pasted = pasteResult.status === 'pasted'
    }

    if (!pasted) {
      return { status: 'paste-failed' }
    }

    const pasteBytes = new TextEncoder().encode(payload).byteLength
    const hostPlatform =
      transport?.getRemotePlatform?.() ??
      resolvePasteIngestHostPlatform(ptyId ? remotePtyOwnerMachineForPtyId(ptyId) : null)
    const waitForDelay = deps?.waitForEnterDelay ?? waitForAgentPasteEnterDelay
    await waitForDelay(hostPlatform, pasteBytes)

    if (!isTargetCurrent()) {
      // Preserve paste progress only when the same target session/PTY still holds the pasted text.
      if (isSameSessionTarget(before, readGuardSnapshot())) {
        runtime.recordPastedBatch({
          paneKey: before.paneKey,
          ptyId: before.ptyId,
          providerSessionId: before.providerSessionId,
          versions
        })
      } else {
        runtime.clearPastedBatch(before.paneKey)
      }
      return { status: 'aborted' }
    }
  } else if (!isTargetCurrent()) {
    return { status: 'aborted' }
  }

  pane.terminal.input('\r')
  if (deps?.recordInput) {
    deps.recordInput()
  } else {
    recordTerminalUserInputForLeaf(tabId, pane.leafId)
  }
  runtime.clearPastedBatch(before.paneKey)
  onSubmitted(versions)
  if (shouldFocusAfterSubmit()) {
    pane.terminal.focus()
  }
  return { status: 'submitted', count: comments.length }
}
