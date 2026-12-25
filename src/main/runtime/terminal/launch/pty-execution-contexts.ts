import type { TerminalIdentitySource } from '../identity/terminal-identity-source'
import type { TerminalCwdTracker } from '../output/terminal-cwd-tracker'
import type { PtyRegistrationClaims } from '../lifecycle/pty-registration-claims'

export type PtyExecutionContextsHost = {
  hasScreen(ptyId: string): boolean
  disposeScreen(ptyId: string): void
  /** Rebuilds the headless screen from the provider's snapshot. */
  rebuildScreen(ptyId: string): void
}

/** Records which WSL distro, if any, a PTY runs in, before its output is read. */
export class PtyExecutionContexts {
  constructor(
    private readonly identity: TerminalIdentitySource,
    private readonly wslDistros: Map<string, string>,
    private readonly claims: PtyRegistrationClaims,
    private readonly cwds: TerminalCwdTracker,
    private readonly host: PtyExecutionContextsHost
  ) {}

  prepare(
    ptyId: string,
    wslDistro: string | null,
    options: { resetIncarnation?: boolean; preserveExisting?: boolean } = {}
  ): boolean {
    const pty = this.identity.ptys.get(ptyId)
    const hadExistingContext = this.wslDistros.has(ptyId) || pty !== undefined
    if (options.preserveExisting && hadExistingContext) {
      // Why: attach-time settings are only a fallback; a live PTY's recorded
      // execution namespace remains authoritative until its provider replies.
      return false
    }

    if (options.resetIncarnation) {
      // Why: an explicit new lifecycle supersedes an unidentifiable exit from the reused PTY id.
      this.claims.get(ptyId)?.exitedIncarnations.clear()
      this.host.disposeScreen(ptyId)
      this.cwds.forget(ptyId)
      this.wslDistros.delete(ptyId)
    }

    const previous = this.wslDistros.get(ptyId) ?? null
    if (wslDistro) {
      this.wslDistros.set(ptyId, wslDistro)
    } else {
      this.wslDistros.delete(ptyId)
    }
    if (pty) {
      this.identity.setPtyWslDistro(pty, wslDistro)
    }
    if (!options.resetIncarnation && previous !== wslDistro && this.host.hasScreen(ptyId)) {
      // Why: bytes parsed with two distro namespaces would leave an internally
      // inconsistent CWD; rebuild from the provider's authoritative snapshot.
      this.cwds.forgetCwd(ptyId)
      this.host.rebuildScreen(ptyId)
    }
    return options.resetIncarnation === true || !hadExistingContext || previous !== wslDistro
  }
}
