import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { getPtyExecutionHost } from '#shared/terminal/pty/lifecycle/terminal-execution-host'
import { assertLegacyAiVaultResumeCommandAllowed } from '../../../ai-vault/structured-sessions/structured-session-ownership'
import type { ResumeCommandScope } from '../../../ai-vault/structured-sessions/structured-session-ownership'

export type TerminalResumeScopesHost = {
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getWslDistro(ptyId: string): string | undefined
  /** The PTY a handle names right now, read without resolving or refusing the handle. */
  getPtyId(handle: string): string | undefined
  ensureStructuredSessionHost: Parameters<typeof assertLegacyAiVaultResumeCommandAllowed>[1]
}

/** The host and distro a resume command typed into a terminal would run on. */
export class TerminalResumeScopes {
  constructor(private readonly host: TerminalResumeScopesHost) {}

  /** Execution scope for resume ownership checks on an existing terminal handle (sync, no OSC7 probe). */
  forHandle(handle: string): ResumeCommandScope | undefined {
    const ptyId = this.host.getPtyId(handle)
    return ptyId ? this.byPtyId(ptyId) : undefined
  }

  /** Execution host/distro scope for resume checks; cwd is accepted only when bound to the caller's own spawn. */
  byPtyId(ptyId: string, trustedCwd?: string | null): ResumeCommandScope | undefined {
    if (getPtyExecutionHost(ptyId)) {
      return { remote: true }
    }
    const pty = this.host.getPty(ptyId)
    if (!pty) {
      return undefined
    }
    if (pty.connectionId) {
      return { remote: true }
    }
    const wslDistro = this.host.getWslDistro(ptyId) ?? pty.wslDistro ?? null
    if (wslDistro) {
      return { wslDistro }
    }
    const distroScope =
      process.platform !== 'win32' || pty.isWsl === false ? { wslDistro: null } : {}
    const cwd = trustedCwd?.trim()
    return cwd ? { cwd, ...distroScope } : distroScope
  }

  /** The checks callers ran on the original text, run again on what a plugin wrote. */
  async assertRewrittenTextAllowed(text: string, ptyId?: string | null): Promise<void> {
    await assertLegacyAiVaultResumeCommandAllowed(
      text,
      this.host.ensureStructuredSessionHost,
      ptyId ? () => this.byPtyId(ptyId) : undefined
    )
  }
}
