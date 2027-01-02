import type { WebSocket } from 'ws'
import type { WebContents } from 'electron'
import { captureOversizedViewportScreenshot } from './cdp-full-page-screenshot'
import { captureScreenshot } from './cdp-screenshot'
import type { CapturePaintHold } from '../debugger/guest-paint-hold'
import { buildPrintToPdfOptions, CdpPdfStreamStore, printPageToPdf } from './cdp-print-to-pdf'
import type { CdpClientResponseWriter } from '../transport/cdp-client-response-writer'
import { readRemoteCliAdmittedPage } from '../../routing/input-ownership/remote-cli-page-admission'
import { errorMessage } from '#shared/errors/error-message'

export class CdpPageCaptureCommands {
  private readonly pdfStreams = new CdpPdfStreamStore()

  constructor(
    private readonly webContents: WebContents,
    private readonly responder: CdpClientResponseWriter,
    private readonly holdPaint: CapturePaintHold
  ) {}

  clear(): void {
    this.pdfStreams.clear()
  }

  ownsHandle(params: Record<string, unknown>): boolean {
    return this.pdfStreams.ownsHandle(params)
  }

  async handlePrintToPdf(
    client: WebSocket,
    clientId: number,
    params: Record<string, unknown>
  ): Promise<void> {
    if (this.webContents.isDestroyed()) {
      this.responder.sendError(clientId, 'Browser tab is no longer available', client)
      return
    }
    try {
      const { data: pdf } = await readRemoteCliAdmittedPage(this.webContents.id, () =>
        printPageToPdf(this.webContents, buildPrintToPdfOptions(params))
      )
      // Printing can finish after disconnect; avoid orphaning a stream after client cleanup.
      if (!this.responder.isActiveClient(client)) {
        return
      }
      const buffer = Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf)
      if (params.transferMode === 'ReturnAsStream') {
        const handle = this.pdfStreams.create(buffer)
        this.responder.sendResult(clientId, { data: '', stream: handle }, client)
        return
      }
      this.responder.sendResult(clientId, { data: buffer.toString('base64') }, client)
    } catch (err) {
      this.responder.sendError(clientId, errorMessage(err), client)
    }
  }

  handleStreamRead(client: WebSocket, clientId: number, params: Record<string, unknown>): void {
    const chunk = this.pdfStreams.read(params)
    if (!chunk) {
      this.responder.sendError(clientId, 'Invalid stream handle', client)
      return
    }
    this.responder.sendResult(
      clientId,
      { base64Encoded: true, data: chunk.data, eof: chunk.eof },
      client
    )
  }

  handleStreamClose(client: WebSocket, clientId: number, params: Record<string, unknown>): void {
    this.pdfStreams.close(params)
    this.responder.sendResult(clientId, {}, client)
  }

  async handleScreenshot(
    client: WebSocket,
    clientId: number,
    params?: Record<string, unknown>
  ): Promise<void> {
    try {
      const result = await captureScreenshot(
        this.webContents,
        params,
        () => this.holdPaint('screenshot'),
        captureOversizedViewportScreenshot
      )
      this.responder.sendResult(clientId, result, client)
    } catch (err) {
      this.responder.sendError(clientId, errorMessage(err), client)
    }
  }
}
