import { toast } from 'sonner'
import { findBotByWorkspace } from '@/components/bots/bot-workspace'
import { translate } from '@/i18n/i18n'
import { readHostBots } from '@/lib/bot-catalog'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import {
  formatBotClaimRefusal,
  moveFailedMessage
} from '@/runtime/window-ownership/window-ownership-toast-labels'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { KeybindingActionId } from '../../../../../shared/keybindings/types'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowClaim,
  type WindowWorkspaceRef
} from '../../../../../shared/window-ownership/window-claims'
import type { ClaimRefusalCode } from '../../../../../shared/window-ownership/window-ownership-contracts'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import {
  moveActiveTabToNewWindow,
  resolveActiveTabToMoveToNewWindow,
  type ActiveWorkspaceViewOverride
} from './move-active-tab-to-new-window'
import { getResolvedExecutionHostIdForWorktree } from './resolved-worktree-execution-host'
import {
  claimWindowItem,
  currentWindowKey,
  primaryClaimForCurrentWindow,
  releaseWindowItem,
  workspaceRefForRenderer
} from './window-ownership-client'

let movingWorkspace = false
let movingBack = false

function resolveActiveWorkspaceTarget(override?: ActiveWorkspaceViewOverride) {
  const state = useAppStore.getState()
  const activeView = override?.activeView ?? state.activeView
  const worktreeId =
    override?.activeWorktreeId !== undefined ? override.activeWorktreeId : state.activeWorktreeId
  const hostId =
    activeView === 'terminal' && worktreeId && worktreeId !== FLOATING_TERMINAL_WORKTREE_ID
      ? getResolvedExecutionHostIdForWorktree(state, worktreeId)
      : null
  if (!worktreeId || !hostId) {
    return null
  }
  const ref = workspaceRefForRenderer(worktreeId, hostId)
  const primary = currentWindowKey() === MAIN_WINDOW_KEY ? null : primaryClaimForCurrentWindow()
  const primaryKey =
    primary?.kind === 'bot'
      ? primary.homeWorkspaceKey
      : primary?.kind === 'workspace'
        ? primary.workspaceKey
        : null
  if (primary && primary.hostId === ref.hostId && primaryKey === ref.workspaceKey) {
    return null
  }
  const bot = findBotByWorkspace(readHostBots(ref.hostId), ref.workspaceKey, ref.hostId)
  const item: WindowClaim = bot
    ? { kind: 'bot', hostId: ref.hostId, homeWorkspaceKey: ref.workspaceKey, botId: bot.id }
    : { kind: 'workspace', hostId: ref.hostId, workspaceKey: ref.workspaceKey }
  return { ref, item, isBot: bot !== null }
}

function showWorkspaceMoveError(
  ref: WindowWorkspaceRef,
  isBot: boolean,
  reason: ClaimRefusalCode,
  rejected = false
): void {
  const failed = () =>
    moveFailedMessage({
      workspaces: [workspaceIdentityOf(ref.hostId, ref.workspaceKey)],
      targetWindowKey: '',
      reason
    })
  const botMessage = rejected
    ? translate('bots.windowMenu.failed', 'Could not open bot in a new window.')
    : formatBotClaimRefusal(reason)
  toast.error(isBot ? botMessage : failed())
}

export function canMoveActiveWorkspaceToNewWindow(override?: ActiveWorkspaceViewOverride): boolean {
  return !movingWorkspace && resolveActiveWorkspaceTarget(override) !== null
}

export function moveActiveWorkspaceToNewWindow(override?: ActiveWorkspaceViewOverride): boolean {
  const target = movingWorkspace ? null : resolveActiveWorkspaceTarget(override)
  if (!target) {
    return false
  }
  movingWorkspace = true
  void claimWindowItem(target.item, 'new-window', { select: true })
    .then((result) => {
      // commit_failed already emits ownership:moveFailed inside the commit rollback.
      if (!result.ok && result.code !== 'commit_failed') {
        showWorkspaceMoveError(target.ref, target.isBot, result.code)
      }
    })
    .catch(() => showWorkspaceMoveError(target.ref, target.isBot, 'target_failed', true))
    .finally(() => {
      movingWorkspace = false
    })
  return true
}

export function canMoveCurrentWindowBackToMainWindow(): boolean {
  return !movingBack && currentWindowKey() !== MAIN_WINDOW_KEY
}

export function moveCurrentWindowBackToMainWindow(): boolean {
  if (movingBack || !canMoveCurrentWindowBackToMainWindow()) {
    return false
  }
  movingBack = true
  void releaseWindowItem(currentWindowKey())
    .catch((error: unknown) => {
      console.warn('[ownership] Move back failed:', error)
    })
    .finally(() => {
      movingBack = false
    })
  return true
}

export function createWindowMoveCommandHandlers(
  claim: (actionId: KeybindingActionId, run: () => void) => boolean,
  context: {
    readonly activeView: AppState['activeView']
    readonly activeWorktreeId: AppState['activeWorktreeId']
    readonly floatingWorkspaceFocused: boolean
  }
): readonly [KeybindingActionId, () => boolean][] {
  const override = { activeView: context.activeView, activeWorktreeId: context.activeWorktreeId }
  const canAct = (): boolean =>
    !context.floatingWorkspaceFocused &&
    useAppStore.getState().activeModal === 'none' &&
    !hasVisibleOverlay()
  return [
    [
      'window.moveWorkspaceToNewWindow',
      () =>
        canAct() && canMoveActiveWorkspaceToNewWindow(override)
          ? claim(
              'window.moveWorkspaceToNewWindow',
              () => void moveActiveWorkspaceToNewWindow(override)
            )
          : false
    ],
    [
      'window.moveTabToNewWindow',
      () =>
        canAct() && resolveActiveTabToMoveToNewWindow(override) !== null
          ? claim('window.moveTabToNewWindow', () => void moveActiveTabToNewWindow(override))
          : false
    ],
    [
      'window.moveBackToMainWindow',
      () =>
        canAct() && canMoveCurrentWindowBackToMainWindow()
          ? claim('window.moveBackToMainWindow', () => void moveCurrentWindowBackToMainWindow())
          : false
    ]
  ]
}
