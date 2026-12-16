import { loadWindowsSecurityAsync } from '../../shared/secure-storage/windows-security-addon'

// Electron collapses overlapping blockers to one type. Modern Standby needs both system and display.
export class WindowsSystemSleepAssertion {
  private release: (() => void) | null = null
  private request: symbol | null = null

  constructor(private readonly logger: Pick<Console, 'warn'>) {}

  start(reason: string): void {
    // Avoid retrying a refused request on each agent status update.
    if (this.request && reason !== 'power-resume') {
      return
    }
    this.request = Symbol()
    void this.acquire(this.request).catch((error) =>
      this.logger.warn('[agent-awake] failed to hold Windows power request', { error })
    )
  }

  private async acquire(request: symbol): Promise<void> {
    const security = await loadWindowsSecurityAsync()
    // Off, a policy change or another resume may have superseded this request while loading.
    if (
      this.request !== request ||
      'error' in security ||
      !security.addon.hasNativeExport('holdSystemAwake')
    ) {
      return
    }
    const release = security.addon.holdSystemAwake()
    this.release?.()
    this.release = release
  }

  stop(): void {
    this.request = null
    this.release?.()
    this.release = null
  }

  dispose(): void {
    this.stop()
  }
}
