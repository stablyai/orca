import type { ZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection-types'

const PERMISSION_MODES_BY_ZCODE_MODE: Record<string, string> = {
  build: 'ask',
  edit: 'accept-edits',
  auto: 'auto',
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

  adopt(mode: unknown): void {
    if (typeof mode === 'string' && mode) {
      this.currentMode = mode
      if (permissionModeOfZcodeMode(mode)) {
        this.nonPlanMode = mode
      }
    }
  }

  get mode(): string | null {
    return this.currentMode
  }

  get permissionMode(): string | undefined {
    return permissionModeOfZcodeMode(
      this.currentMode === 'plan' ? this.nonPlanMode : this.currentMode
    )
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
        : this.currentMode === 'plan'
          ? 'plan'
          : (permissionMode ?? this.nonPlanMode)
    await connection.request('session/setMode', { sessionId, mode }, { timeoutMs })
    this.adopt(mode)
    if (permissionMode) {
      this.nonPlanMode = permissionMode
    }
    return { [key]: value }
  }
}
