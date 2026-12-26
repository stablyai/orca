import { BrowserError } from '../../browser-error'
import { sendGuestCdpCommand } from '../../cdp/debugger/guest-cdp-command'
import { redactKagiSessionToken } from '../../../../shared/browser/navigation/browser-url'
import { assertFinitePointerValues } from '../../cdp/input/cdp-pointer-input'
import { acquireElectronDebugger } from '../../cdp/debugger/electron-debugger-lease'
import { assertExpectedPageUrlForStep } from '../../cdp/input/browser-expected-page-url'
import { assertUploadFilesExist } from '../../cdp/input/browser-upload-files'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  AGENT_DOWNLOAD_REPLY_DEADLINE_MS,
  AGENT_DOWNLOAD_START_TIMEOUT_MS
} from '../../../../shared/browser/downloads/agent-download-timing'
import type { WebContents } from 'electron'
import type { BrowserUploadResult } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import {
  FILE_INPUT_FRAME_URL_FUNCTION,
  FILE_UPLOAD_TARGET_FUNCTION
} from '../../cdp/input/browser-element-functions'
import type { CapturedElement } from '../../cdp/commands/cdp-element-capture'
import { interceptFileChooser, type OpenedFileChooser } from '../../cdp/input/guest-file-chooser'
import { readRecord, readString } from '../../cdp/input/guest-frame-input-sessions'
import type { AgentBrowserCommandExecutor } from '../command-queue/agent-browser-command-executor'
import type { AgentBrowserElementCalls } from './agent-browser-element-calls'
import { waitForPagePaint } from './agent-browser-page-input'
import { assertBrowserPasswordAgentMayRead } from '../../../browser-passwords/browser-password-agent-page-guard'

/** Files a page takes in or hands out. */
export class AgentBrowserFileCommands {
  constructor(
    private readonly executor: Pick<
      AgentBrowserCommandExecutor,
      'browserManager' | 'enqueuePageAction' | 'execAgentBrowser' | 'requireTargetWebContents'
    >,
    private readonly elementCalls: AgentBrowserElementCalls
  ) {}

  async upload(
    element: string,
    filePaths: string[],
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserUploadResult> {
    return this.executor.enqueuePageAction(
      worktreeId,
      browserPageId,
      async (sessionName) => {
        await assertUploadFilesExist(filePaths)
        const target = await this.elementCalls.captureElement(sessionName, element)
        const { wc, captured } = target
        const chooser = await interceptFileChooser(wc, captured.sessionId)
        try {
          const isFileInput = await this.elementCalls.callElementFunction(
            sessionName,
            target,
            element,
            'upload to',
            FILE_UPLOAD_TARGET_FUNCTION,
            { userGesture: true }
          )
          const input =
            isFileInput === true
              ? captured
              : await this.openedFileInput(sessionName, wc, element, await chooser.next())
          const frame = await this.elementCalls.sendElementCdpCommand(
            sessionName,
            wc,
            'Runtime.callFunctionOn',
            {
              objectId: input.objectId,
              functionDeclaration: FILE_INPUT_FRAME_URL_FUNCTION,
              returnByValue: true
            },
            input.sessionId
          )
          const frameUrl = readRecord(frame, 'result')?.value
          await this.elementCalls.sendElementCdpCommand(
            sessionName,
            wc,
            'DOM.setFileInputFiles',
            { files: filePaths, objectId: input.objectId },
            input.sessionId
          )
          return {
            uploaded: filePaths.length,
            ...(typeof frameUrl === 'string' ? { frameUrl: redactKagiSessionToken(frameUrl) } : {})
          }
        } finally {
          await chooser.release()
        }
      },
      { elements: [element], blockFileChooser: false }
    )
  }

  private async openedFileInput(
    sessionName: string,
    wc: WebContents,
    element: string,
    opened: OpenedFileChooser | null
  ): Promise<CapturedElement> {
    if (!opened?.backendNodeId) {
      throw new BrowserError(
        'browser_element_not_interactable',
        `Cannot upload to ${element}: ${opened ? 'its file picker has no file input' : 'clicking it opened no file picker'}`
      )
    }
    const resolved = await this.elementCalls.sendElementCdpCommand(
      sessionName,
      wc,
      'DOM.resolveNode',
      { backendNodeId: opened.backendNodeId },
      opened.sessionId
    )
    const objectId = readString(readRecord(resolved, 'object'), 'objectId')
    if (!objectId) {
      throw new BrowserError('browser_error', `Could not resolve the file input ${element} opened`)
    }
    return { objectId, sessionId: opened.sessionId }
  }

  // Orca's will-download handler picks every save path, so agent-browser's own download
  // (CDP download behavior + rename) never sees the file; claim the download here instead.
  async download(
    selector: string,
    savePath: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<{ path: string }> {
    if (!path.isAbsolute(savePath)) {
      throw new BrowserError('invalid_argument', `--path must be an absolute path: ${savePath}`)
    }
    const replyDeadline = Date.now() + AGENT_DOWNLOAD_REPLY_DEADLINE_MS
    return this.executor.enqueuePageAction(
      worktreeId,
      browserPageId,
      async (sessionName, target) => {
        // The page can write a filled password into the file it hands over; replies get scrubbed,
        // a file the agent reads from disk cannot be.
        assertBrowserPasswordAgentMayRead(target.webContentsId, '`download`')
        await mkdir(path.dirname(savePath), { recursive: true })
        const claim = this.executor.browserManager.downloadClaims.claimNext(
          target.webContentsId,
          savePath
        )
        try {
          await this.executor.execAgentBrowser(sessionName, ['click', selector])
          if (!(await withTimeout(claim.started, AGENT_DOWNLOAD_START_TIMEOUT_MS, false))) {
            throw new BrowserError(
              'browser_download_not_started',
              `Clicking ${selector} did not start a download within ${AGENT_DOWNLOAD_START_TIMEOUT_MS / 1000}s.`
            )
          }
          const finished = await withTimeout(
            claim.finished,
            Math.max(0, replyDeadline - Date.now()),
            null
          )
          if (!finished) {
            throw new BrowserError(
              'browser_download_in_progress',
              `The download is still in progress and will be saved to ${savePath}.`
            )
          }
          if (finished.status !== 'completed') {
            throw new BrowserError(
              'browser_download_failed',
              finished.error ?? `The download was ${finished.status}.`
            )
          }
          return { path: savePath }
        } finally {
          claim.release()
        }
      },
      { elements: [selector] }
    )
  }

  /** A viewer's file drag, with files it staged on this host. */
  async dropFiles(
    x: number,
    y: number,
    files: string[],
    worktreeId?: string,
    browserPageId?: string
  ): Promise<{ dropped: number }> {
    return this.executor.enqueuePageAction(
      worktreeId,
      browserPageId,
      async (_sessionName, target) => {
        assertFinitePointerValues({ x, y })
        await assertUploadFilesExist(files)
        const wc = this.executor.requireTargetWebContents(target)
        const lease = acquireElectronDebugger(wc)
        try {
          await waitForPagePaint(this.executor.browserManager, wc, target.webContentsId)
          const data = { items: [], files, dragOperationsMask: 1 }
          for (const type of ['dragEnter', 'dragOver', 'drop']) {
            assertExpectedPageUrlForStep()
            await sendGuestCdpCommand(wc, 'Input.dispatchDragEvent', { type, x, y, data })
          }
          return { dropped: files.length }
        } finally {
          lease.release()
        }
      },
      { ensureSession: false, blockFileChooser: false }
    )
  }
}
