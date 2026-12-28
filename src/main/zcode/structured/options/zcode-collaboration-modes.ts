import type { ZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection-types'

// ZCode native modes: build (ask), edit (accept-edits), yolo (full-access), plan (interactionMode).
// ZCode reserves "auto" and denies every tool call under it (`mode.auto.unimplemented`), so Orca
// never writes "auto" and always maps an incoming "auto" to ask/build.
const PERMISSION_BY_ZCODE_MODE: Record<string, string> = {
  build: 'ask',
  edit: 'accept-edits',
  auto: 'ask',
  yolo: 'full-access'
}

const ZCODE_MODE_BY_PERMISSION: Record<string, string> = {
  ask: 'build',
  'accept-edits': 'edit',
  'full-access': 'yolo'
}

export function permissionModeOfZcodeMode(mode: string | null | undefined): string | undefined {
  return mode ? PERMISSION_BY_ZCODE_MODE[mode] : undefined
}

export function zcodeModeOfPermissionMode(permissionMode: string | undefined): string | undefined {
  return permissionMode ? ZCODE_MODE_BY_PERMISSION[permissionMode] : undefined
}

export class ZcodeCollaborationModes {
  private currentMode: string | null = null
  private nonPlanMode = 'build'
  private planEnabled = false
  private legacyPlanMode = false
  private pendingPlanSync = false

  adopt(mode: unknown, planEnabled?: unknown): void {
    if (typeof mode !== 'string' || !mode) {
      return
    }
    if (mode === 'plan' && typeof planEnabled !== 'boolean') {
      this.legacyPlanMode = true
    }
    const nextPlan =
      typeof planEnabled === 'boolean'
        ? planEnabled
        : mode === 'plan' || (this.planEnabled && !this.legacyPlanMode)
    if (mode !== 'plan') {
      this.currentMode = mode
      if (mode === 'auto') {
        this.nonPlanMode = 'build'
      } else if (permissionModeOfZcodeMode(mode) && (!this.planEnabled || !nextPlan)) {
        this.nonPlanMode = mode
      }
    }
    this.planEnabled = nextPlan
  }

  get mode(): string | null {
    return this.planEnabled ? 'plan' : this.currentMode
  }

  get isPlan(): boolean {
    return this.planEnabled
  }

  get baseMode(): string {
    return this.nonPlanMode
  }

  get needsPlanSync(): boolean {
    return this.pendingPlanSync || this.planEnabled
  }

  clearPlanSync(): void {
    this.pendingPlanSync = false
  }

  get permissionMode(): string | undefined {
    return permissionModeOfZcodeMode(this.planEnabled ? this.nonPlanMode : this.currentMode)
  }

  async write(
    connection: Pick<ZcodeAppServerConnection, 'request'>,
    sessionId: string,
    key: 'interactionMode' | 'permissionMode',
    value: string,
    timeoutMs: number | null,
    signal?: AbortSignal
  ): Promise<Record<string, string>> {
    const mappedPermission = key === 'permissionMode' ? zcodeModeOfPermissionMode(value) : undefined
    if (key === 'permissionMode' && !mappedPermission) {
      throw new Error(`ZCode has no collaboration mode for permission "${value}"`)
    }
    const targetMode =
      key === 'interactionMode'
        ? value === 'plan'
          ? 'plan'
          : this.nonPlanMode
        : this.planEnabled
          ? 'plan'
          : (mappedPermission ?? this.nonPlanMode)

    await connection.request(
      'session/setMode',
      { sessionId, mode: targetMode },
      { timeoutMs, signal }
    )
    const nextPlan = key === 'interactionMode' ? value === 'plan' : this.planEnabled
    if (nextPlan !== this.planEnabled || key === 'interactionMode') {
      this.pendingPlanSync = true
    }
    this.adopt(targetMode, nextPlan)
    if (mappedPermission) {
      this.nonPlanMode = mappedPermission
    }
    return { [key]: value }
  }
}
