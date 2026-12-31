import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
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

type SubmitTerminalSelectionCommentsResult =
  | { status: 'empty' }
  | { status: 'aborted' }
  | { status: 'paste-failed' }
  | { status: 'submitted'; count: number }

type SubmitTerminalSelectionCommentsArgs = {
  comments: readonly TerminalSelectionComment[]
  hasTypedTerminalPromptText: boolean
  pane: ManagedPane
  tabId: string
  worktreeId: string
  getManager: () => PaneManager | null
  getPaneTransports: () => Map<number, PtyTransport>
  readGuardSnapshot: () => PendingCommentSubmitGuardSnapshot
  onSubmitted: () => void
  shouldFocusAfterSubmit: () => boolean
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
  shouldFocusAfterSubmit
}: SubmitTerminalSelectionCommentsArgs): Promise<SubmitTerminalSelectionCommentsResult> {
  const payload = formatTerminalSelectionComments(comments, {
    appendToExistingPrompt: hasTypedTerminalPromptText
  })
  if (!payload) {
    return { status: 'empty' }
  }

  const before = readGuardSnapshot()
  if (
    !before.paneMounted ||
    before.agentWaitingOnPromptOrPermission ||
    before.hasExternalModalOrOverlay
  ) {
    return { status: 'aborted' }
  }

  const transport = getPaneTransports().get(pane.id)
  const ptyId = transport?.getPtyId() ?? null
  const isTargetCurrent = (): boolean => {
    if (
      !isTerminalPanePasteTargetCurrent({
        manager: getManager(),
        paneTransports: getPaneTransports(),
        paneId: pane.id,
        leafId: pane.leafId,
        transport,
        ptyId
      })
    ) {
      return false
    }
    return !shouldAbortPendingCommentSubmitAfterPaste(before, readGuardSnapshot())
  }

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

  if (pasteResult.status !== 'pasted') {
    return { status: 'paste-failed' }
  }

  const pasteBytes = new TextEncoder().encode(payload).byteLength
  const hostPlatform =
    transport?.getRemotePlatform?.() ??
    resolvePasteIngestHostPlatform(ptyId ? remotePtyOwnerMachineForPtyId(ptyId) : null)
  await waitForAgentPasteEnterDelay(hostPlatform, pasteBytes)

  if (!isTargetCurrent()) {
    return { status: 'aborted' }
  }

  pane.terminal.input('\r')
  recordTerminalUserInputForLeaf(tabId, pane.leafId)
  onSubmitted()
  if (shouldFocusAfterSubmit()) {
    pane.terminal.focus()
  }
  return { status: 'submitted', count: comments.length }
}
