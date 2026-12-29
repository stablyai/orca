import type { BackendRuntimeCoreIpcHostParams } from '#shared/backend/backend-runtime-contract'
import { ipcMain, webContents, type WebContents } from 'electron'
import type { ProjectMovePauseMessage } from '#shared/project/move/project-move-pause'
import type { WslMoveTypingLockRequest } from '#shared/wsl-move/wsl-move-typing-lock'
import { windowOfSender } from '../../window/app-window-registry'
import { sendToSenderWindow } from '../../window/app-window-routing'
import { wslMoveReloadableWindow } from '../wsl/wsl-move-reloadable-window'

type Page = {
  locked: boolean
  outdated: boolean
  pauses: Set<string>
  worktrees: Set<string>
  forget: () => void
  loading?: Promise<void>
}
const pages = new Map<WebContents, Page>()

function track(contents: WebContents): Page {
  const existing = pages.get(contents)
  if (existing) {
    return existing
  }
  const forget = () => {
    if (pages.get(contents) === page) {
      pages.delete(contents)
    }
    contents.removeListener('did-navigate', forget)
    contents.removeListener('destroyed', forget)
    contents.removeListener('render-process-gone', forget)
  }
  contents.once('did-navigate', forget)
  contents.once('destroyed', forget)
  contents.once('render-process-gone', forget)
  const page: Page = {
    locked: false,
    outdated: false,
    pauses: new Set(),
    worktrees: new Set(),
    forget
  }
  pages.set(contents, page)
  return page
}

export function noteMoveMessage(contents: WebContents, channel: string, value: unknown): void {
  if (channel === 'ui:wslMoveTypingLock') {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Internal host messages originate in the move typing relay.
    const request = value as WslMoveTypingLockRequest
    if (request.phase === 'lock') {
      track(contents).locked = true
    }
    if (request.phase === 'unlock') {
      const page = pages.get(contents)
      if (page) {
        page.locked = false
        page.outdated = false
      }
    }
  } else if (channel === 'ui:projectMovePause') {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Internal host messages originate in the project pause relay.
    const message = value as ProjectMovePauseMessage
    if (message.phase === 'prepare') {
      const page = track(contents)
      page.pauses.add(message.requestId)
      for (const id of message.worktreeIds) {
        page.worktrees.add(id)
      }
    } else if (message.phase === 'release') {
      pages.get(contents)?.pauses.delete(message.requestId)
    } else if (message.phase === 'resume') {
      const page = pages.get(contents)
      for (const id of message.worktreeIds) {
        page?.worktrees.delete(id)
      }
    }
  } else {
    return
  }
  const page = pages.get(contents)
  if (page && !page.locked && !page.pauses.size && !page.worktrees.size) {
    page.forget()
  }
}

export async function handleMoveWindowAction(
  action: Extract<
    BackendRuntimeCoreIpcHostParams,
    { op: 'markMovePagesOutdated' | 'wslMovePresence' | 'reloadForMove' }
  >
): Promise<unknown> {
  if (action.op === 'reloadForMove') {
    return reloadForMove(action.senderId)
  }
  if (action.op === 'wslMovePresence') {
    const { wslMoveUserPresence } = await import('../wsl/wsl-move-user-away')
    return wslMoveUserPresence()
  }
  for (const page of pages.values()) {
    if (page.locked) {
      page.outdated = true
    }
  }
  return true
}

export function isOutdatedMovePage(id: number | undefined): boolean {
  if (id && pages.size) {
    for (const [contents, page] of pages) {
      if (contents.id === id) {
        return page.outdated
      }
    }
  }
  return false
}

async function reloadForMove(id: number): Promise<void> {
  const contents = webContents.fromId(id)
  if (!contents || contents.isDestroyed() || windowOfSender(contents)?.trust !== 'full') {
    return
  }
  const page = track(contents)
  if (page.loading) {
    return page.loading
  }
  const win = wslMoveReloadableWindow(contents, ipcMain)
  page.loading = new Promise<void>((resolve, reject) => {
    const remove = win.allowUnload()
    const stop = win.onLoadedOrGone(() => {
      remove()
      stop()
      page.forget()
      resolve()
    })
    try {
      win.reload()
    } catch (error) {
      remove()
      stop()
      reject(error)
    }
  })
  return page.loading
}

export function releaseLostCoreMoves(): void {
  for (const [contents, page] of pages) {
    for (const requestId of page.pauses) {
      sendToSenderWindow(contents, 'ui:projectMovePause', {
        protocol: 1,
        requestId,
        phase: 'release'
      })
    }
    if (page.worktrees.size) {
      sendToSenderWindow(contents, 'ui:projectMovePause', {
        phase: 'resume',
        worktreeIds: [...page.worktrees],
        when: 'user-input'
      })
    }
    if (page.outdated) {
      void reloadForMove(contents.id).catch((error) =>
        console.warn('[wsl-move] Could not reload:', error)
      )
    } else {
      if (page.locked) {
        sendToSenderWindow(contents, 'ui:wslMoveTypingLock', { phase: 'unlock' })
      }
      page.forget()
    }
  }
}
