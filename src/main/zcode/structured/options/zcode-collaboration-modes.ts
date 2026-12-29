import type { ZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection-types'
import {
  asJsonRecord as asRecord,
  readNonEmptyString as readString
} from '../../app-server/zcode-json-record'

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

function readModeFromSetModeResult(result: unknown): {
  mode: string | undefined
  planEnabled: boolean | undefined
} {
  const root = asRecord(result)
  const snapshot = asRecord(root?.snapshot) ?? root
  const settings = asRecord(snapshot?.settings) ?? snapshot
  const permRec = asRecord(settings?.permission)
  const modeRec = asRecord(settings?.mode)
  const projectionRec = asRecord(snapshot?.projection)
  const sessionRec = asRecord(snapshot?.session)
  const mode =
    readString(permRec?.mode) ??
    readString(modeRec?.current) ??
    readString(projectionRec?.mode) ??
    readString(sessionRec?.mode)
  const planEnabled =
    typeof permRec?.planEnabled === 'boolean'
      ? permRec.planEnabled
      : typeof modeRec?.planEnabled === 'boolean'
        ? modeRec.planEnabled
        : typeof projectionRec?.planEnabled === 'boolean'
          ? projectionRec.planEnabled
          : undefined
  return { mode, planEnabled }
}

export class ZcodeCollaborationModes {
  private currentMode: string | null = null
  private nonPlanMode = 'build'
  private nonPlanModePinned = false
  private planEnabled = false
  private legacyPlanMode = false
  private pendingPlanSync = false
  private v4Unsupported = false

  adopt(mode: unknown, planEnabled?: unknown): void {
    if (typeof mode !== 'string' || !mode) {
      return
    }
    if (mode === 'plan' && typeof planEnabled !== 'boolean') {
      this.legacyPlanMode = true
    } else if (typeof planEnabled === 'boolean') {
      this.legacyPlanMode = false
    }
    const nextPlan =
      typeof planEnabled === 'boolean'
        ? planEnabled
        : mode === 'plan' || (this.planEnabled && !this.legacyPlanMode)
    if (mode !== 'plan') {
      this.currentMode = mode
      if (mode === 'auto') {
        if (!nextPlan || !this.nonPlanModePinned) {
          this.nonPlanMode = 'build'
        }
      } else if (permissionModeOfZcodeMode(mode)) {
        if (!nextPlan) {
          this.nonPlanMode = mode
          this.nonPlanModePinned = false
        } else if (!this.nonPlanModePinned) {
          this.nonPlanMode = mode
        } else if (mode === this.nonPlanMode) {
          this.nonPlanModePinned = false
        }
      }
    }
    this.planEnabled = nextPlan
  }

  /** Record Plan and chosen permission on session open so leaving Plan restores the chosen mode. */
  seedPlanPermission(permissionMode: string | undefined): void {
    this.planEnabled = true
    const mapped = zcodeModeOfPermissionMode(permissionMode)
    if (mapped) {
      this.nonPlanMode = mapped
      this.nonPlanModePinned = true
    }
  }

  get mode(): string | null {
    return this.planEnabled ? 'plan' : this.currentMode
  }

  get isPlan(): boolean {
    return this.planEnabled
  }

  get isLegacyPlan(): boolean {
    return this.legacyPlanMode
  }

  get baseMode(): string {
    return this.nonPlanMode
  }

  get currentBaseMode(): string | null {
    return this.currentMode
  }

  get needsPlanSync(): boolean {
    return !this.v4Unsupported && (this.pendingPlanSync || this.planEnabled)
  }

  clearPlanSync(): void {
    this.pendingPlanSync = false
  }

  markV4Unsupported(): void {
    this.v4Unsupported = true
    this.pendingPlanSync = false
  }

  get permissionMode(): string | undefined {
    return permissionModeOfZcodeMode(this.planEnabled ? this.nonPlanMode : this.currentMode)
  }

  /** Provider-enforced permission mode; excludes legacy-Plan picks deferred until leaving Plan. */
  get effectivePermissionMode(): string | undefined {
    if (this.planEnabled && this.legacyPlanMode && this.nonPlanModePinned) {
      return permissionModeOfZcodeMode(this.currentMode)
    }
    return this.permissionMode
  }

  async write(
    connection: Pick<ZcodeAppServerConnection, 'request'>,
    sessionId: string,
    key: 'interactionMode' | 'permissionMode',
    value: string,
    timeoutMs: number | null,
    signal?: AbortSignal
  ): Promise<Record<string, string>> {
    if (key === 'permissionMode') {
      const mappedPermission = zcodeModeOfPermissionMode(value)
      if (!mappedPermission) {
        throw new Error(`ZCode has no collaboration mode for permission "${value}"`)
      }
      // Legacy ZCode (<4.2) has no decoupled planEnabled; setMode(edit|yolo) would exit Plan.
      if (this.planEnabled && this.legacyPlanMode) {
        this.nonPlanMode = mappedPermission
        this.nonPlanModePinned = true
        this.pendingPlanSync = true
        return { permissionMode: value }
      }
      const result = await connection.request(
        'session/setMode',
        { sessionId, mode: mappedPermission },
        { timeoutMs, signal }
      )
      const reported = readModeFromSetModeResult(result)
      if (reported.mode && reported.mode !== mappedPermission) {
        this.nonPlanModePinned = false
        this.adopt(reported.mode, reported.planEnabled ?? this.planEnabled)
        throw new Error(
          `ZCode refused permission mode change to "${mappedPermission}" (running "${reported.mode}")`
        )
      }
      this.currentMode = mappedPermission
      this.nonPlanMode = mappedPermission
      this.nonPlanModePinned = this.planEnabled
      if (this.planEnabled) {
        this.pendingPlanSync = true
      }
      return { permissionMode: value }
    }

    const nextPlan = value === 'plan'
    const targetMode = nextPlan ? 'plan' : this.nonPlanMode
    const result = await connection.request(
      'session/setMode',
      { sessionId, mode: targetMode },
      { timeoutMs, signal }
    )
    const reported = readModeFromSetModeResult(result)
    if (nextPlan) {
      // ZCode 4.2+ session/setMode preserves the prior planEnabled until v4/command sendText runs;
      // preserve legacyPlanMode when older ZCode reports mode: 'plan' without a planEnabled boolean.
      if (reported.mode === 'plan' && typeof reported.planEnabled !== 'boolean') {
        this.legacyPlanMode = true
      } else if (typeof reported.planEnabled === 'boolean') {
        this.legacyPlanMode = false
      }
      this.planEnabled = true
      this.pendingPlanSync = true
      return { interactionMode: value }
    }

    if (reported.mode === 'plan' || (reported.mode && reported.mode !== targetMode)) {
      this.nonPlanModePinned = false
      this.adopt(
        reported.mode,
        reported.mode === 'plan' ? true : (reported.planEnabled ?? this.planEnabled)
      )
      throw new Error(
        reported.mode === 'plan'
          ? 'ZCode refused leaving plan mode'
          : `ZCode refused mode change to "${targetMode}" (running "${reported.mode}")`
      )
    }
    this.pendingPlanSync = true
    this.nonPlanModePinned = false
    this.currentMode = targetMode
    this.nonPlanMode = targetMode
    this.planEnabled = false
    return { interactionMode: value }
  }
}
