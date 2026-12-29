/**
 * Finds every installed distro with an unmoved project. The window reports only the open project's
 * distro, so without this another one is never checked until the user opens it.
 */
import { WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS } from './wsl-move-orchestrator-away'
import type { WslMoveOrchestratorPorts } from './wsl-move-orchestrator-ports'

export class WslMoveEveryDistroCheck {
  private cancelRetry: (() => void) | null = null
  private stopped = false

  constructor(
    private readonly ports: Pick<
      WslMoveOrchestratorPorts,
      | 'autoMoveEnabled'
      | 'autoMovesBridgeProjects'
      | 'hasUnmovedProject'
      | 'listKnownDistros'
      | 'schedule'
    >,
    /** Reads the user's stored choices again if needed; false while they can't be read. */
    private readonly readChoices: () => boolean,
    /** Runs the distro's step, which arms its own re-checks. */
    private readonly check: (distro: string) => Promise<void>
  ) {}

  async run(): Promise<void> {
    this.cancel()
    if (!this.ports.autoMoveEnabled() || !this.ports.autoMovesBridgeProjects()) {
      return
    }
    // The registry, not wsl.exe: an uninstalled distro gets no check that would repeat for good.
    const distros = this.readChoices()
      ? await this.ports.listKnownDistros().catch(() => null)
      : null
    if (this.stopped) {
      return
    }
    if (!distros) {
      this.cancel()
      this.cancelRetry = this.ports.schedule(
        WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS,
        () => void this.run()
      )
      return
    }
    await Promise.all(
      distros
        .filter((distro) => this.ports.hasUnmovedProject(distro))
        .map((distro) => this.check(distro))
    )
  }

  stop(): void {
    this.stopped = true
    this.cancel()
  }

  private cancel(): void {
    this.cancelRetry?.()
    this.cancelRetry = null
  }
}
