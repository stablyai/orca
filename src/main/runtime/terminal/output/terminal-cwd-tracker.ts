import {
  OSC7_PREFIX,
  extractLastOsc7Uri,
  extractOscScanTail,
  osc7ScanTailMayContinue
} from '../../../daemon/emulation/osc7-uri-extraction'
import { createTrailingMarkerPrefixFinder } from '../../../../shared/terminal/output/trailing-marker-prefix'
import { parseFileUriPathParts } from '../../../daemon/emulation/osc7-file-uri'
import { extractUncShareHost } from '../../../../shared/file-access/unc-host'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { isWindowsAbsolutePathLike } from '../../../../shared/file-access/cross-platform-path'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { wslPaneCwdOnDrive } from '../../../wsl/filesystem/wsl-automount-root'

const findOsc7PrefixCarry = createTrailingMarkerPrefixFinder(OSC7_PREFIX)

export type TerminalCwdTrackerHost = {
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getWslDistro(ptyId: string): string | undefined
}

/** Each PTY's live directory and file URI host, as its shell reports them through OSC 7. */
export class TerminalCwdTracker {
  private readonly scanTails = new Map<string, string>()
  private readonly cwds = new Map<string, string>()
  private readonly fileUriHostnames = new Map<string, string>()

  constructor(private readonly host: TerminalCwdTrackerHost) {}

  cwdOf(ptyId: string): string | undefined {
    return this.cwds.get(ptyId)
  }

  fileUriHostnameOf(ptyId: string): string | undefined {
    return this.fileUriHostnames.get(ptyId)
  }

  private extractLastReport(
    ptyId: string,
    data: string
  ): { path: string; hostname: string } | null {
    let previousTail = this.scanTails.get(ptyId)
    if (previousTail && !osc7ScanTailMayContinue(previousTail, data)) {
      // A dead introducer fragment holds no report; drop it so this chunk keeps the fast path.
      this.scanTails.delete(ptyId)
      previousTail = undefined
    }
    if (!previousTail && !data.includes(OSC7_PREFIX)) {
      // Carry a split introducer so the next chunk can complete the report.
      const prefixFragment = findOsc7PrefixCarry(data)
      if (prefixFragment) {
        this.scanTails.set(ptyId, prefixFragment)
      }
      return null
    }
    const input = `${previousTail ?? ''}${data}`
    const scanTail = extractOscScanTail(input, 4096)
    if (scanTail.length > 0) {
      this.scanTails.set(ptyId, scanTail)
    } else {
      this.scanTails.delete(ptyId)
    }
    const uri = extractLastOsc7Uri(input)
    const pty = this.host.getPty(ptyId)
    const pathFlavor = ptyPathFlavor(pty)
    const worktreePath = pty?.worktreeId
      ? splitWorktreeIdForFilesystem(pty.worktreeId)?.worktreePath
      : undefined
    const report = uri
      ? parseFileUriPathParts(uri, {
          pathFlavor,
          remotePosixAuthority: !!pty?.connectionId && pathFlavor !== 'win32',
          wslDistro: pty?.connectionId
            ? undefined
            : (this.host.getWslDistro(ptyId) ?? pty?.wslDistro ?? undefined),
          uncHost: worktreePath ? extractUncShareHost(worktreePath) : undefined
        })
      : null
    // A remote host's WSL paths name its distros, not this computer's.
    return report && !pty?.connectionId
      ? { ...report, path: wslPaneCwdOnDrive(report.path) }
      : report
  }

  recordOutput(ptyId: string, data: string): { cwd: string | null; cwdChanged: boolean } {
    const osc7 = this.extractLastReport(ptyId, data)
    const cwd = osc7?.path ?? null
    const cwdChanged = cwd !== null && cwd.trim().length > 0 && this.cwds.get(ptyId) !== cwd
    if (cwdChanged) {
      this.cwds.set(ptyId, cwd)
    }
    if (osc7) {
      if (osc7.hostname) {
        this.fileUriHostnames.set(ptyId, osc7.hostname)
      } else {
        this.fileUriHostnames.delete(ptyId)
      }
    }
    return { cwd, cwdChanged }
  }

  /** A provider snapshot's directory, unless the shell has already reported one. */
  seedCwd(ptyId: string, cwd: string | null): void {
    if (!this.cwds.has(ptyId) && cwd?.trim()) {
      this.cwds.set(ptyId, cwd)
    }
  }

  /** Output was lost, so a report split across chunks can no longer complete. */
  dropPartialReport(ptyId: string): void {
    this.scanTails.delete(ptyId)
  }

  forgetCwd(ptyId: string): void {
    this.cwds.delete(ptyId)
  }

  forgetReported(ptyId: string): void {
    this.cwds.delete(ptyId)
    this.fileUriHostnames.delete(ptyId)
  }

  forget(ptyId: string): void {
    this.dropPartialReport(ptyId)
    this.forgetReported(ptyId)
  }
}

export function ptyPathFlavor(pty?: RuntimePtyWorktreeRecord | null): 'posix' | 'win32' {
  if (!pty?.connectionId) {
    return process.platform === 'win32' ? 'win32' : 'posix'
  }
  const worktreePath = splitWorktreeIdForFilesystem(pty.worktreeId)?.worktreePath
  return worktreePath && isWindowsAbsolutePathLike(worktreePath) ? 'win32' : 'posix'
}
