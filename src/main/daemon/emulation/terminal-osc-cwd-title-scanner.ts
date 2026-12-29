import { extractLastOscTitle } from '#shared/agent-status/title/osc-title-extraction'
import {
  extractOscTitleScanTail,
  OSC_TITLE_SCAN_TAIL_LIMIT
} from '#shared/agent-status/title/osc-title-scan-tail'
import { parseFileUriPath } from './osc7-file-uri'
import { extractOscScanTail, scanOsc7Uris } from './osc7-uri-extraction'

export type TerminalOscCwdTitleScannerOptions = {
  pathFlavor?: 'posix' | 'win32'
  remotePosixAuthority?: boolean
  wslDistro?: string
  uncHost?: string | null
}

export class TerminalOscCwdTitleScanner {
  scanTail = ''
  private readonly parseOptions: TerminalOscCwdTitleScannerOptions
  cwd: string | null = null
  lastTitle: string | null = null

  constructor(options: TerminalOscCwdTitleScannerOptions = {}) {
    this.parseOptions = options
  }

  /** Reuse a pre-scanned OSC title when no incomplete OSC tail is open from an earlier chunk. */
  applyPreScannedTitle(title: string | null): boolean {
    if (this.scanTail.length > 0) {
      return false
    }
    if (title !== null) {
      this.lastTitle = title
    }
    return true
  }

  scanOrApplyPreScanned(
    data: string,
    preScanned?: { title: string | null; cleanTail: boolean }
  ): void {
    if (preScanned?.cleanTail && this.applyPreScannedTitle(preScanned.title)) {
      return
    }
    this.scan(data)
  }

  scan(data: string): void {
    // Skip scans on plain output while retaining a trailing ESC for a split OSC introducer.
    if (this.scanTail.length === 0 && !data.includes('\x1b]')) {
      this.scanTail = data.endsWith('\x1b') ? '\x1b' : ''
      return
    }
    const input = this.scanTail.length === 0 ? data : this.scanTail + data
    const tail = extractOscScanTail(input, OSC_TITLE_SCAN_TAIL_LIMIT)
    const titleTail =
      tail.length === OSC_TITLE_SCAN_TAIL_LIMIT ? extractOscTitleScanTail(input) : ''
    this.scanTail = titleTail.length === OSC_TITLE_SCAN_TAIL_LIMIT ? titleTail : tail
    scanOsc7Uris(input, (uri) => {
      const parsed = parseFileUriPath(uri, {
        pathFlavor: this.parseOptions.pathFlavor,
        remotePosixAuthority: this.parseOptions.remotePosixAuthority,
        wslDistro: this.parseOptions.wslDistro,
        uncHost: this.parseOptions.uncHost
      })
      if (parsed) {
        this.cwd = parsed
      }
    })
    if (!input.includes('\x1b]0;') && !input.includes('\x1b]1;') && !input.includes('\x1b]2;')) {
      return
    }
    const lastTitle = extractLastOscTitle(input)
    if (lastTitle !== null) {
      this.lastTitle = lastTitle
    }
  }
}
