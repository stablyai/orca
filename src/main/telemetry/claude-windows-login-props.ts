import { getClaudeProfileRouter } from '../claude-accounts/profiles/routing/claude-profile-installed-router'
import { readUserClaudeConfigDir } from '../claude-accounts/profiles/claude-profile-paths'
import {
  readClaudeWindowsEntry,
  type ClaudeWindowsEntry
} from '../claude-accounts/runtime-auth/claude-windows-credentials'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import type { ClaudeWindowsLoginStore } from '#shared/telemetry/schemas/telemetry-app-event-schemas'

const READ_TIMEOUT_MS = 2_000

const STORE = {
  off: 'off',
  none: 'on_no_entry',
  found: 'on_entry',
  refused: 'on_refused',
  unavailable: 'on_store_unavailable',
  unreadable: 'on_unreadable',
  unknown: 'switch_unknown'
} as const satisfies Record<ClaudeWindowsEntry['kind'], ClaudeWindowsLoginStore>

// The most telling state wins, so one failing saved account shows beside healthy ones.
const BY_WEIGHT: readonly ClaudeWindowsLoginStore[] = [
  'on_unreadable',
  'on_store_unavailable',
  'on_refused',
  'on_entry',
  'on_no_entry',
  'switch_unknown',
  'off'
]

async function readStore(): Promise<ClaudeWindowsLoginStore | undefined> {
  const router = getClaudeProfileRouter()
  const systemDir = router?.userConfigDir() ?? readUserClaudeConfigDir(process.env)
  const dirs = [systemDir, ...((await router?.accountHomesAsync()) ?? [])]
  const stores = await Promise.all(
    dirs.map(
      async (dir) =>
        STORE[
          (await readClaudeWindowsEntry({ credentialsFileConfigDir: dir, keychainConfigDir: dir }))
            .kind
        ]
    )
  )
  return BY_WEIGHT.find((store) => stores.includes(store))
}

/** Whether Claude keeps a login on this computer in Windows Credential Manager, as one fixed word. */
export function readClaudeWindowsLoginStore(): Promise<ClaudeWindowsLoginStore | undefined> {
  return withTimeout(
    readStore().catch(() => undefined),
    READ_TIMEOUT_MS,
    undefined
  )
}
