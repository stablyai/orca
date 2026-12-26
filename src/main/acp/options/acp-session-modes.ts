import type { SessionConfigOption, SessionModeState } from '../generated/acp-protocol.generated'
import { acpWithCurrentMode } from './acp-select-choices'

/** Session modes an agent reports instead of a mode config option. */
export class AcpSessionModes {
  private state: SessionModeState | null = null

  adopt(state: SessionModeState | null | undefined): void {
    this.state = state ?? null
  }

  has(): boolean {
    return this.state !== null
  }

  currentModeId(): string | null {
    return this.state?.currentModeId ?? null
  }

  adoptCurrent(
    modeId: string,
    configOptions: readonly SessionConfigOption[]
  ): SessionConfigOption[] {
    if (this.state) {
      this.state = { ...this.state, currentModeId: modeId }
    }
    return acpWithCurrentMode(configOptions, modeId) ?? [...configOptions]
  }

  reported(
    values: Readonly<Partial<Record<string, string>>> | undefined,
    configCurrent: string | null | undefined,
    applied: string | null
  ): string | null {
    if (!values) {
      return applied
    }
    const current = configCurrent ?? this.state?.currentModeId
    return current
      ? (Object.entries(values).find(([, value]) => value === current)?.[0] ?? null)
      : null
  }
}
