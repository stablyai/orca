import { join } from 'node:path'
import { writeTextAtomicallyAsync } from '../../../filesystem/atomic-text-write-async'
import { ConcurrentFileEditError } from '../../../filesystem/concurrent-file-edit-guard'
import {
  writeCodexSettingsBaseline,
  type CodexGuestCarryForward,
  type CodexSettingsBaseline
} from './config-settings-baseline'

const CODEX_GUEST_CARRY_FORWARD_MARKER = '# orca: tab edit kept from before the update'

/**
 * Turn kept values back into ordinary pending tab edits: strip their marks from the managed copy,
 * then point the baseline at the distro value each one overrode, so the engine promotes them (or a
 * newer tab edit) and a distro edit to the key still wins. A save racing the strip waits a pass.
 */
export async function migrateGuestCarryForward(
  runtimeHomePath: string,
  runtimeConfig: string,
  baseline: CodexSettingsBaseline,
  carry: CodexGuestCarryForward
): Promise<void> {
  const stripped = stripCarryForwardMarkers(runtimeConfig)
  // Stripped first: a baseline without the field over marked lines would promote the marks.
  if (stripped !== runtimeConfig) {
    try {
      await writeTextAtomicallyAsync(join(runtimeHomePath, 'config.toml'), stripped, {
        expectedRaw: runtimeConfig,
        backup: false,
        mode: 0o600
      })
    } catch (error) {
      if (error instanceof ConcurrentFileEditError) {
        return
      }
      throw error
    }
  }
  const settings = new Map(baseline.settings)
  for (const [key, { system }] of carry.settings) {
    settings.set(key, system)
  }
  const registrations = new Map(baseline.registrations)
  for (const { promotion, system } of carry.registrations) {
    if (promotion.kind === 'append') {
      // Untracked, so a table the distro lacks counts as a tab addition again.
      registrations.delete(promotion.key)
    } else if (promotion.field === 'enabled') {
      const fields = new Map(registrations.get(promotion.key))
      if (system === null) {
        fields.delete('enabled')
      } else {
        fields.set('enabled', system)
      }
      registrations.set(promotion.key, fields)
    }
  }
  await writeCodexSettingsBaseline(runtimeHomePath, {
    ...baseline,
    settings,
    registrations,
    guestCarryForward: undefined
  })
}

function stripCarryForwardMarkers(config: string): string {
  return config
    .split('\n')
    .filter((line) => line.trim() !== CODEX_GUEST_CARRY_FORWARD_MARKER)
    .map((line) => {
      const cr = line.endsWith('\r') ? '\r' : ''
      const body = cr ? line.slice(0, -1) : line
      return body.endsWith(CODEX_GUEST_CARRY_FORWARD_MARKER)
        ? `${body.slice(0, -CODEX_GUEST_CARRY_FORWARD_MARKER.length).trimEnd()}${cr}`
        : line
    })
    .join('\n')
}
