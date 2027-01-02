import type {
  BrowserJavaScriptDialogAnswer,
  BrowserJavaScriptDialogPrompt
} from '#shared/browser/prompts/browser-javascript-dialog'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import {
  browserPagePromptOrigin,
  closeBrowserPagePrompts,
  openBrowserPagePrompt,
  type BrowserPagePromptTarget
} from './browser-page-prompts'
import { flushStreamedBrowserClipboardCaptureOnDialog } from '../input/browser-streamed-clipboard-capture'

type RunDialogInfo = {
  frame?: { origin?: string } | null
  dialogType: string
  messageText: string
  defaultPromptText: string
}
type RunDialogCallback = (success: boolean, userInput: string) => void
type RunDialogListener = (info: RunDialogInfo, callback: RunDialogCallback) => void

type OpenDialog = {
  guest: Electron.WebContents
  dialog: BrowserJavaScriptDialogPrompt
  callback: RunDialogCallback
  askedInWindow: boolean
}

type BrowserJavaScriptDialogWatcher = {
  opened: (dialog: BrowserJavaScriptDialogPrompt) => void
  closed?: () => void
}

const openDialogs = new Map<number, OpenDialog>()
const dialogWatchers = new Map<number, Set<BrowserJavaScriptDialogWatcher>>()

export function getBrowserJavaScriptDialog(guestId: number): BrowserJavaScriptDialogPrompt | null {
  return openDialogs.get(guestId)?.dialog ?? null
}

/** Before the page hears back: it may open its next dialog as soon as it does. */
function releaseDialog({ guest }: OpenDialog, guestId: number): void {
  openDialogs.delete(guestId)
  closeBrowserPagePrompts(guest, 'javascript-dialog')
  for (const watcher of dialogWatchers.get(guestId) ?? []) {
    watcher.closed?.()
  }
}

/** False when the page has no dialog open. */
export function answerBrowserJavaScriptDialog(
  guestId: number,
  answer: BrowserJavaScriptDialogAnswer
): boolean {
  const open = openDialogs.get(guestId)
  if (!open) {
    return false
  }
  releaseDialog(open, guestId)
  open.callback(answer.accept, answer.accept ? answer.promptText : '')
  return true
}

/** An unseen prompt() would block its page for good. True when it was declined. */
export function declineUnseenBrowserPrompt(guestId: number): boolean {
  const open = openDialogs.get(guestId)
  return (
    open?.dialog.type === 'prompt' &&
    !open.askedInWindow &&
    !dialogWatchers.has(guestId) &&
    answerBrowserJavaScriptDialog(guestId, { accept: false, promptText: '' })
  )
}

export function watchBrowserJavaScriptDialogs(
  guestId: number,
  watcher: BrowserJavaScriptDialogWatcher
): () => void {
  let watchers = dialogWatchers.get(guestId)
  if (!watchers) {
    watchers = new Set()
    dialogWatchers.set(guestId, watchers)
  }
  watchers.add(watcher)
  return () => {
    watchers.delete(watcher)
    if (watchers.size === 0 && dialogWatchers.get(guestId) === watchers) {
      dialogWatchers.delete(guestId)
    }
  }
}

export function onBrowserJavaScriptDialogOpened(
  guestId: number,
  opened: BrowserJavaScriptDialogWatcher['opened']
): () => void {
  return watchBrowserJavaScriptDialogs(guestId, { opened })
}

function parseAnswer(value: unknown): BrowserJavaScriptDialogAnswer | undefined {
  if (
    typeof value === 'object' &&
    value !== null &&
    'accept' in value &&
    typeof value.accept === 'boolean' &&
    'promptText' in value &&
    typeof value.promptText === 'string'
  ) {
    return { accept: value.accept, promptText: value.promptText }
  }
  return undefined
}

/**
 * Electron's own `-run-dialog` listener shows a sheet over the whole Orca window and refuses
 * prompts; agents answered the same dialog over CDP, which left that sheet stuck. Orca owns it
 * instead, and every answer goes through it: a CDP close event can't say which dialog closed.
 */
export function installBrowserJavaScriptDialogs(
  guest: Electron.WebContents,
  resolveTarget: () => BrowserPagePromptTarget | null,
  leaveHtmlFullscreen?: () => void
): void {
  const guestId = guest.id
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: WebContents is an EventEmitter; its types list only public events, not Electron's private dialog events.
  const events = guest as unknown as NodeJS.EventEmitter
  events.removeAllListeners('-run-dialog')

  const forget = (): void => {
    const open = openDialogs.get(guestId)
    if (!open) {
      return
    }
    releaseDialog(open, guestId)
    // Chromium has let go of its own dialogs, but a page in prompt() stays blocked until this reply.
    if (open.dialog.type === 'prompt') {
      open.callback(false, '')
    }
  }

  const onRunDialog: RunDialogListener = (info, callback) => {
    // One dialog per page: a second frame's dialog while one is showing is dismissed.
    if (openDialogs.has(guestId)) {
      callback(false, '')
      return
    }
    const dialog: BrowserJavaScriptDialogPrompt = {
      type:
        info.dialogType === 'confirm' || info.dialogType === 'prompt' ? info.dialogType : 'alert',
      message: info.messageText,
      defaultPromptText: info.dialogType === 'prompt' ? info.defaultPromptText : '',
      // Name the frame that asked, as Chrome does, so an embedded page can't speak as the site.
      origin: browserPagePromptOrigin(info.frame?.origin ?? guest.getURL())
    }
    const open: OpenDialog = { guest, dialog, callback, askedInWindow: false }
    openDialogs.set(guestId, open)
    // With no window to ask in, the dialog waits for an agent or a phone to answer it.
    const opening = openBrowserPagePrompt({
      kind: 'javascript-dialog',
      requester: guest,
      target: resolveTarget(),
      details: () => dialog,
      waitsForAnswer: true,
      parseAnswer,
      settle: (answer) => {
        if (openDialogs.get(guestId) === open) {
          answerBrowserJavaScriptDialog(guestId, answer ?? { accept: false, promptText: '' })
        }
      }
    })
    open.askedInWindow = opening !== 'no-window'
    if (declineUnseenBrowserPrompt(guestId)) {
      return
    }
    if (dialog.type === 'prompt') {
      // The window draws the question, under a page in HTML fullscreen.
      leaveHtmlFullscreen?.()
    }
    flushStreamedBrowserClipboardCaptureOnDialog(guestId)
    for (const watcher of dialogWatchers.get(guestId) ?? []) {
      watcher.opened(dialog)
    }
  }

  events.on('-run-dialog', onRunDialog)
  events.on('-cancel-dialogs', forget)
  guest.on('render-process-gone', forget)
  events.on('-ready-to-commit-navigation', ({ isMainFrame }: { isMainFrame: boolean }) => {
    // Chromium knows of no prompt to cancel. It still waits on an alert here, and cancels that at the commit.
    if (isMainFrame && openDialogs.get(guestId)?.dialog.type === 'prompt') {
      forget()
    }
  })
  guest.once('destroyed', forget)
}

/** Where Chromium cuts the words of alert() and confirm(). */
const DIALOG_TEXT_MAX = 10_240

/**
 * Whether the frame and all above it belong to the page's own site. Those share its thread, so none of
 * them can go away while the page waits for an answer; one inside another site's frame could.
 */
function isOwnFrame(frame: Electron.WebFrameMain, pageOrigin: string): boolean {
  if (!frame.parent) {
    return true
  }
  // Every origin without a site, such as a sandboxed frame's, reads 'null' and equals no other.
  return (
    frame.origin === pageOrigin && pageOrigin !== 'null' && isOwnFrame(frame.parent, pageOrigin)
  )
}

function ownSenderFrame(event: Electron.IpcMainEvent): Electron.WebFrameMain | null {
  try {
    const frame = event.senderFrame
    return frame && isOwnFrame(frame, event.sender.mainFrame.origin) ? frame : null
  } catch {
    // A frame that is already gone throws when read.
    return null
  }
}

/**
 * The page's prompt() arrives over sync IPC, since Electron never opens one. It joins the page's
 * alert and confirm; a page Orca doesn't own dialogs for keeps Electron's listener, which declines.
 */
export function runBrowserWindowPrompt(
  event: Electron.IpcMainEvent,
  message: unknown,
  defaultText: unknown
): void {
  const frame = ownSenderFrame(event)
  let asked = false
  // The page is blocked until it gets a reply, so every way out of the dialog has to call this.
  const answer: RunDialogCallback = (accepted, text) => {
    // A null nobody chose would let a page that retries until it has an answer spin forever.
    const unanswered = asked ? null : false
    event.returnValue = accepted ? text : unanswered
  }
  const info: RunDialogInfo = {
    frame,
    dialogType: 'prompt',
    messageText: sliceAtCodeUnitLimit(String(message), DIALOG_TEXT_MAX),
    defaultPromptText: sliceAtCodeUnitLimit(String(defaultText), DIALOG_TEXT_MAX)
  }
  if (!frame || !event.sender.emit('-run-dialog', info, answer)) {
    answer(false, '')
  }
  asked = true
}
