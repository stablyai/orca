/**
 * What Orca's own moves (Stage 2) did while the user was away: what moved, that one stopped for
 * good and needs them, or that the projects left can't move without them. The move reloads the
 * window when it commits and runs while nobody watches, so a passing toast would be missed: the
 * notice stays until dismissed, across reloads and restarts, because main keeps it on the record
 * until the window reports it seen.
 */
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type {
  WslMoveNoticeSkipped,
  WslMoveOrchestratorNotice,
  WslMoveOrchestratorRecord
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { wslMoveVisibleNotice } from '../../../../shared/wsl-move/wsl-move-orchestrator-notice'
import { TRAILING_ACTIONS_CLASS_NAMES } from '@/components/ui/sonner'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { wslMoveOrchestratorLine } from './wsl-move-orchestrator-copy'
import {
  skippedText,
  unlistedWorkspacesText,
  type WslAutoMoveNoticeProjectName
} from './wsl-move-auto-move-notice-skipped'
import { showWslMoveKeptChats, wslMoveKeptChatCount } from './wsl-move-kept-chats'

const NOTICE_ID = 'wsl-move-auto-notice:'
/** The notices this window shows, by toast id, so one main cleared is taken down too. */
const shown = new Set<string>()
/** Projects a shown notice lists that this window had no name for (its lists may load after it). */
const unnamed = new Map<string, WslMoveNoticeSkipped['kind']>()

/** The kept chats each shown moved notice speaks of, by distro. */
const chatsTold = new Map<string, number>()

/** Whether a shown notice's sentence about kept chats is out of date (they load after it). */
export function wslAutoMoveNoticesChatsChanged(): boolean {
  for (const [distro, told] of chatsTold) {
    if (wslMoveKeptChatCount(distro) !== told) {
      return true
    }
  }
  return false
}

/** Whether a project a shown notice could not name has a name now: only then is it redrawn. */
export function wslAutoMoveNoticesGainNames(nameOf: WslAutoMoveNoticeProjectName): boolean {
  for (const [id, kind] of unnamed) {
    if (nameOf(id, kind) !== undefined) {
      return true
    }
  }
  return false
}

function seen(distro: string): void {
  void window.api.wslMove.orchestratorUserAction({ distro, action: 'notice-seen' })
}

function keptChatsText(count: number): string | null {
  return count > 0
    ? translate(
        'wslMove.orchestrator.autoMovedNoticeChats',
        'Your open chats are still on this computer. Find them in the sidebar under Moved to WSL hosts.',
        {
          count,
          defaultValue_one:
            'Your open chat is still on this computer. Find it in the sidebar under Moved to WSL hosts.'
        }
      )
    : null
}

function nextMoveText(count: number): string {
  return translate(
    'wslMove.orchestrator.autoMovedPartNoticeNext',
    'Orca tries the other {{count}} the next time you’re away.',
    { count, defaultValue_one: 'Orca tries the other one the next time you’re away.' }
  )
}

function noticeText(
  record: WslMoveOrchestratorRecord,
  notice: WslMoveOrchestratorNotice,
  nameOf: WslAutoMoveNoticeProjectName,
  chats: number
) {
  const { distro, state } = record
  if (notice.kind === 'moved') {
    const moved = translate(
      'wslMove.orchestrator.autoMovedNoticeDetail',
      'They open from the host now. The sidebar lists them under Moved to WSL hosts.'
    )
    const skipped = skippedText(distro, notice, nameOf)
    // The user's own later move took the rest.
    const allMoved = state.kind === 'done' && state.nextCheckAt === undefined
    const nothingNext =
      state.kind === 'idle' || state.kind === 'distro-gone' || state.kind === 'distro-replaced'
    // Also once the rest was removed: Orca must not claim the user's own move.
    const byUserTitle = notice.byUser
      ? translate(
          'wslMove.orchestrator.movedPartNotice',
          'Some of your {{distro}} projects moved to its WSL host.',
          { distro }
        )
      : null
    if (notice.later && !allMoved) {
      return {
        title:
          byUserTitle ??
          translate(
            'wslMove.orchestrator.autoMovedPartNotice',
            'Orca moved some of your {{distro}} projects to its WSL host while you were away.',
            { distro }
          ),
        description: [
          translate(
            'wslMove.orchestrator.autoMovedPartNoticeDetail',
            'Together they hold too much for one move.'
          ),
          // Not once the user said Not now, or cancelled the next move.
          nothingNext || (state.kind === 'parked' && !notice.byUser)
            ? null
            : notice.byUser
              ? translate(
                  'wslMove.orchestrator.movedPartNoticeNext',
                  'To move the others, use Move projects on the {{distro}} host in Settings.',
                  { distro }
                )
              : nextMoveText(notice.later),
          keptChatsText(chats),
          skipped
        ]
          .filter(Boolean)
          .join(' ')
      }
    }
    return {
      title:
        byUserTitle ??
        translate(
          'wslMove.orchestrator.autoMovedNotice',
          'Orca moved your {{distro}} projects to its WSL host while you were away.',
          { distro }
        ),
      description: [moved, keptChatsText(chats), skipped].filter(Boolean).join(' ')
    }
  }
  if (notice.kind === 'left-behind') {
    return {
      title: translate(
        'wslMove.orchestrator.autoLeftBehindNotice',
        'Some {{distro}} projects stay on this computer.',
        { distro }
      ),
      description: skippedText(distro, notice, nameOf) ?? ''
    }
  }
  const line =
    state.kind === 'parked' && state.reason === notice.reason
      ? wslMoveOrchestratorLine(record)
      : null
  return {
    title: translate(
      'wslMove.orchestrator.autoStoppedNotice',
      'Orca stopped moving your {{distro}} projects on its own.',
      { distro }
    ),
    description:
      line?.text ??
      translate(
        'wslMove.orchestrator.autoStoppedNoticeDetail',
        'Check the {{distro}} host in Settings, then choose Check again.',
        { distro }
      )
  }
}

/** Shows each record's notice once (by id), and takes down any main no longer holds. */
export function showWslAutoMoveNotices(
  records: Iterable<WslMoveOrchestratorRecord>,
  nameOf: WslAutoMoveNoticeProjectName = () => undefined
): void {
  const current = new Set<string>()
  unnamed.clear()
  chatsTold.clear()
  for (const record of records) {
    const notice = wslMoveVisibleNotice(record)
    const unlisted = unlistedWorkspacesText(record)
    if (!notice && !unlisted) {
      continue
    }
    if (notice && notice.kind !== 'needs-attention') {
      for (const { id, kind } of notice.skipped ?? []) {
        if (nameOf(id, kind) === undefined) {
          unnamed.set(id, kind)
        }
      }
    }
    const { distro } = record
    const id = `${NOTICE_ID}${distro.toLowerCase()}`
    current.add(id)
    const chats = notice?.kind === 'moved' ? wslMoveKeptChatCount(distro) : 0
    if (notice?.kind === 'moved') {
      chatsTold.set(distro, chats)
    }
    const text = notice ? noticeText(record, notice, nameOf, chats) : null
    const title = text?.title ?? unlisted
    const description = text ? [text.description, unlisted].filter(Boolean).join(' ') : undefined
    // Only the main window's sidebar has the section.
    const canShowChats = chats > 0 && isMainWindow()
    const ok = {
      label: translate('wslMove.orchestrator.autoMovedNoticeOk', 'OK'),
      onClick: () => seen(distro)
    }
    toast(title, {
      id,
      description,
      duration: Infinity,
      // Both always set: a redraw keeps what it leaves out.
      action: canShowChats
        ? {
            label: translate('wslMove.orchestrator.showChats', 'Show chats', {
              count: chats,
              defaultValue_one: 'Show chat'
            }),
            onClick: (event) => {
              // The notice stays until OK: it may list projects still to read about.
              event.preventDefault()
              showWslMoveKeptChats(distro)
            }
          }
        : ok,
      cancel: canShowChats ? ok : undefined,
      classNames: canShowChats ? TRAILING_ACTIONS_CLASS_NAMES : undefined,
      // Only the user's dismissal: one this window makes (main cleared it) has nothing to report.
      onDismiss: () => {
        if (shown.has(id)) {
          seen(distro)
        }
      }
    })
  }
  for (const id of shown) {
    if (!current.has(id)) {
      // Forgotten first, so its onDismiss knows the user did not dismiss it.
      shown.delete(id)
      toast.dismiss(id)
    }
  }
  for (const id of current) {
    shown.add(id)
  }
}
