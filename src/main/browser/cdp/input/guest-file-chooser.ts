import type { WebContents } from 'electron'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { BrowserError } from '../../browser-error'
import { acquireElectronDebugger } from '../debugger/electron-debugger-lease'
import { sendGuestCdpCommand } from '../debugger/guest-cdp-command'
import { withTimeout as rejectAfterTimeout } from '../commands/cdp-command-timeout'
import { runOutsideRemoteCliBrowserScope } from '../../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import { getActiveRpcCaller } from '../../../runtime/rpc/callers/active-call'
import {
  askBrowserFileChooserViewer,
  browserFileChooserViewer,
  cancelHeldFileChooser
} from '../../guest-lifecycle/prompts/browser-file-chooser-viewers'
import { registerFileChooserFrameCoverage } from './file-chooser-frame-coverage'
import { endWithFrameSession } from './cross-site-frame-session-end'
import { assertFrameAnswered } from './cross-site-frame-hit-test'
import { readRecord, readString, settle } from './guest-frame-input-sessions'

// A click's user activation lasts 5s in Chromium, so its picker cannot open any later.
const FILE_CHOOSER_OPEN_TIMEOUT_MS = 5_000
// A hung page must not wedge its command queue on setup or cleanup.
const PAGE_REPLY_TIMEOUT_MS = 2_000

export type OpenedFileChooser = {
  backendNodeId: number | null
  sessionId: string | undefined
  multiple: boolean
  directory?: boolean
}

type FileChooserInterception = {
  /** The next chooser the page opened, or null when none opened in time. */
  next(): Promise<OpenedFileChooser | null>
  /** Whether a chooser has opened since interception began. */
  readonly opened: boolean
  release(): Promise<void>
}

/**
 * Catches file choosers opened from a frame's CDP session, or from the page's (a click activates
 * ancestor frames too), instead of showing the OS dialog.
 */
export async function interceptFileChooser(
  wc: WebContents,
  frameSessionId: string | undefined,
  // Cancel tells the page its picker closed; upload keeps it pending to set files.
  { cancel = false }: { cancel?: boolean } = {}
): Promise<FileChooserInterception> {
  const sessionIds: (string | undefined)[] = [...new Set([undefined, frameSessionId])]
  const { promise: opened, resolve: resolveOpened } = Promise.withResolvers<OpenedFileChooser>()
  let openedAny = false
  let abandoned = false
  const onMessage = (
    _event: unknown,
    method: string,
    params: { backendNodeId?: number; mode?: string } | undefined,
    eventSessionId?: string
  ): void => {
    const sessionId = eventSessionId || undefined
    if (method === 'Page.fileChooserOpened' && sessionIds.includes(sessionId)) {
      openedAny = true
      resolveOpened({
        backendNodeId: params?.backendNodeId ?? null,
        sessionId,
        multiple: params?.mode === 'selectMultiple'
      })
    }
  }
  // The getter throws once the guest is destroyed, e.g. after a click that closes its popup.
  const dbg = wc.debugger
  dbg.on('message', onMessage)
  const send = endWithFrameSession(wc, (method, params, sessionId) =>
    sendGuestCdpCommand(wc, method, params, sessionId)
  )
  const enableIn = async (sessionId: string | undefined): Promise<void> => {
    // Chromium reports choosers only with Page on; a page with no agent session may not have it.
    await send('Page.enable', {}, sessionId)
    if (abandoned) {
      return
    }
    await send(
      'Page.setInterceptFileChooserDialog',
      cancel ? { enabled: true, cancel: true } : { enabled: true },
      sessionId
    )
  }
  // Input routed into a cross-site frame after this began needs that frame's session caught too.
  const unregisterCoverage = registerFileChooserFrameCoverage(wc, async (sessionId, wait) => {
    if (abandoned || sessionIds.includes(sessionId)) {
      return
    }
    sessionIds.push(sessionId)
    const enabled = enableIn(sessionId)
    if (wait === 'long') {
      assertFrameAnswered((await settle(enabled, wait)).outcome, sessionId)
      await enabled
      return
    }
    await rejectAfterTimeout(
      enabled,
      PAGE_REPLY_TIMEOUT_MS,
      'The page is not responding, so Orca did not send the input.'
    )
  })
  const release = async (): Promise<void> => {
    unregisterCoverage()
    // A frame enable still waiting on its page must not turn interception back on after this.
    abandoned = true
    try {
      if (wc.isDestroyed()) {
        return
      }
      // Desktop-owned cleanup: a revoked host scope must not leave the user's pickers intercepted.
      await runOutsideRemoteCliBrowserScope(() =>
        Promise.all(
          sessionIds.map((sessionId) =>
            // Best-effort: a page that never answers keeps its queue moving.
            withTimeout(
              sendGuestCdpCommand(
                wc,
                'Page.setInterceptFileChooserDialog',
                { enabled: false },
                sessionId
              ),
              PAGE_REPLY_TIMEOUT_MS,
              undefined
            )
          )
        )
      )
    } finally {
      // Only now: a chooser the input opened can be reported after the input's reply, but before this one's.
      dbg.removeListener('message', onMessage)
    }
  }
  try {
    // Both wait on the renderer. Release follows any sent enable in order; abandon stops later ones.
    await rejectAfterTimeout(
      Promise.all(sessionIds.map(enableIn)),
      PAGE_REPLY_TIMEOUT_MS,
      'The page is not responding, so Orca did not send the input.'
    )
  } catch (error) {
    abandoned = true
    await release()
    throw error
  }
  return {
    next: () => withTimeout<OpenedFileChooser | null>(opened, FILE_CHOOSER_OPEN_TIMEOUT_MS, null),
    get opened() {
      return openedAny
    },
    release
  }
}

/** Agent or remote input must not raise the OS file dialog, which activates Orca over the user's work. */
export async function withFileChooserBlocked<T>(
  wc: WebContents,
  run: () => Promise<T>,
  { agent }: { agent: boolean }
): Promise<T> {
  // A streaming device's own input opens the picker on that device instead. Queued commands run in their own call.
  const caller = getActiveRpcCaller()
  const viewer =
    !agent && caller?.kind === 'paired-device'
      ? browserFileChooserViewer(wc.id, caller.deviceId)
      : null
  const debuggerLease = acquireElectronDebugger(wc)
  try {
    const chooser = await interceptFileChooser(wc, undefined, { cancel: viewer === null })
    const ran = await run().then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error })
    )
    await chooser.release()
    const opened = chooser.opened ? await chooser.next() : null
    if (viewer && opened) {
      if (ran.ok) {
        const directory = await readFileChooserDirectory(wc, opened)
        if (
          askBrowserFileChooserViewer(wc, viewer, directory ? { ...opened, directory } : opened)
        ) {
          return ran.value
        }
      }
      // Held for the viewer but not handed over: close it, as a cancelled picker is.
      await cancelHeldFileChooser(wc, opened)
    }
    if (!ran.ok) {
      throw ran.error
    }
    if (!chooser.opened) {
      return ran.value
    }
    throw new BrowserError(
      'browser_file_chooser_opened',
      agent
        ? 'The action opened a file picker, which Orca closed so the system dialog would not take over the screen. To choose files, run `upload --element <ref> --files <paths>` on the file input or the button that opens it.'
        : "This page's file picker can't open from a remote view."
    )
  } finally {
    debuggerLease.release()
  }
}

// CDP's Page.fileChooserOpened reports only selectSingle/selectMultiple, so inspect the input node directly.
async function readFileChooserDirectory(
  wc: WebContents,
  opened: OpenedFileChooser
): Promise<boolean> {
  if (opened.backendNodeId === null || wc.isDestroyed()) {
    return false
  }
  try {
    const described = await rejectAfterTimeout(
      sendGuestCdpCommand(
        wc,
        'DOM.describeNode',
        { backendNodeId: opened.backendNodeId },
        opened.sessionId
      ),
      PAGE_REPLY_TIMEOUT_MS,
      'The page did not answer.'
    )
    const node = readRecord(described, 'node')
    if (readString(node, 'nodeName')?.toUpperCase() !== 'INPUT') {
      return false
    }
    const rawAttributes = node?.attributes
    if (!Array.isArray(rawAttributes)) {
      return false
    }
    let hasWebkitDirectory = false
    let inputType: string | undefined
    for (let i = 0; i + 1 < rawAttributes.length; i += 2) {
      const name = typeof rawAttributes[i] === 'string' ? rawAttributes[i].toLowerCase() : ''
      if (name === 'webkitdirectory') {
        hasWebkitDirectory = true
      } else if (name === 'type' && typeof rawAttributes[i + 1] === 'string') {
        inputType = rawAttributes[i + 1].toLowerCase()
      }
    }
    return hasWebkitDirectory && (inputType === undefined || inputType === 'file')
  } catch {
    return false
  }
}
