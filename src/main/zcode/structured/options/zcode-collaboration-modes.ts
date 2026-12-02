import type { ZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection-types'

const PERMISSION_MODES_BY_ZCODE_MODE: Record<string, string> = {
  build: 'ask',
  edit: 'accept-edits',
  // The official runtime reserves Auto and denies every call under it, so a session still in
  // that mode reads as Ask (and leaving Plan restores build, never the reserved mode).
  auto: 'ask',
  yolo: 'full-access'
}

/** The zcode collaboration mode a session reports, as Orca's permission vocabulary. */
export function permissionModeOfZcodeMode(mode: string | null): string | undefined {
  return mode ? PERMISSION_MODES_BY_ZCODE_MODE[mode] : undefined
}

/** The zcode collaboration mode an Orca permission pick writes; undefined has no equivalent. */
export function zcodeModeOfPermissionMode(permissionMode: string): string | undefined {
  for (const [mode, permission] of Object.entries(PERMISSION_MODES_BY_ZCODE_MODE)) {
    if (permission === permissionMode) {
      return mode
    }
  }
  return undefined
}

export class ZcodeCollaborationModes {
  private currentMode: string | null = null
  private nonPlanMode = 'build'
  private planEnabled = false
  private legacyPlanMode = false

  adopt(mode: unknown, planEnabled?: unknown): void {
    if (typeof mode !== 'string' || !mode) {
      return
    }
    if (mode === 'plan' && typeof planEnabled !== 'boolean') {
      this.legacyPlanMode = true
    }
    // Newer settings expose permission mode only; old settings still report Plan as a mode.
    const nextPlan =
      typeof planEnabled === 'boolean'
        ? planEnabled
        : mode === 'plan' || (this.planEnabled && !this.legacyPlanMode)
    if (mode !== 'plan') {
      this.currentMode = mode
      // The reserved Auto never becomes the restored non-Plan mode: the runtime denies it.
      // Adopting it also retires any earlier Full access pick — leaving Plan must not restore yolo.
      if (mode === 'auto') {
        this.nonPlanMode = 'build'
      }
      const restorable = mode !== 'auto' && permissionModeOfZcodeMode(mode)
      if (restorable && (!this.planEnabled || !nextPlan)) {
        this.nonPlanMode = mode
      }
    }
    this.planEnabled = nextPlan
  }

  get mode(): string | null {
    return this.planEnabled ? 'plan' : this.currentMode
  }

  get permissionMode(): string | undefined {
    return permissionModeOfZcodeMode(this.planEnabled ? this.nonPlanMode : this.currentMode)
  }

  async write(
    connection: Pick<ZcodeAppServerConnection, 'request'>,
    sessionId: string,
    key: 'interactionMode' | 'permissionMode',
    value: string,
    timeoutMs: number | null
  ): Promise<Record<string, string>> {
    const permissionMode = key === 'permissionMode' ? zcodeModeOfPermissionMode(value) : null
    if (key === 'permissionMode' && !permissionMode) {
      throw new Error(`zcode has no collaboration mode for permission ${value}`)
    }
    // Plan is read-only; a permission pick there changes only the mode restored on leaving it.
    const mode =
      key === 'interactionMode'
        ? value === 'plan'
          ? 'plan'
          : this.nonPlanMode
        : this.planEnabled
          ? 'plan'
          : (permissionMode ?? this.nonPlanMode)
    await connection.request('session/setMode', { sessionId, mode }, { timeoutMs })
    this.adopt(mode, mode === 'plan')
    if (permissionMode) {
      this.nonPlanMode = permissionMode
    }
    return { [key]: value }
  }
}
