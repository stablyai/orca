import { e2eConfig } from '@/app-shell/startup/e2e-config'
import type { CodexSystemDefaultIdentity } from '../../../shared/agent-accounts/managed-account-types'
import type { QuiboMachineHealth } from '../../../shared/quibo/control-room-types'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import {
  SMOKE_DISPLAY_EMAIL,
  SMOKE_DISPLAY_HOSTNAME,
  smokeDisplayPath
} from '../../../shared/quibo/smoke-display'

// Display only: every function returns its input unchanged outside the smoke run.
const smoke = e2eConfig.smokeDisplay ?? null

export function displayHostname<T extends string | null>(name: T): T | string {
  return smoke && name ? SMOKE_DISPLAY_HOSTNAME : name
}

/** Only fake computers carry this prefix; they keep their name so a run with two can tell them apart. */
const SYNTHETIC_HOSTNAME = /^smoke-/

export function displayPath(path: string): string {
  return smokeDisplayPath(path, smoke)
}

export function displayEmail<T extends string | null | undefined>(email: T): T | string {
  return smoke && email ? SMOKE_DISPLAY_EMAIL : email
}

export function displayMachineHealth(health: QuiboMachineHealth): QuiboMachineHealth {
  return smoke
    ? {
        ...health,
        hostname: SYNTHETIC_HOSTNAME.test(health.hostname)
          ? health.hostname
          : SMOKE_DISPLAY_HOSTNAME,
        topProcesses: health.topProcesses?.map((process, index) => ({
          ...process,
          command: `process-${index + 1}`
        }))
      }
    : health
}

/** Hosts read from the real ~/.ssh/config stay off screen. */
export function displaySshTargets(targets: SshTarget[]): SshTarget[] {
  return smoke ? targets.filter((target) => target.source === 'manual') : targets
}

export function displayCodexIdentity(
  identity: CodexSystemDefaultIdentity | undefined
): CodexSystemDefaultIdentity | undefined {
  return smoke && identity
    ? { ...identity, email: displayEmail(identity.email), workspaceLabel: null }
    : identity
}
