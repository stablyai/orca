import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { durableWriteTempPath, writeFileDurableSync } from '../../filesystem/durable-file-write'
import { loadWindowsNativeRegistry, WINDOWS_REG_SZ } from '../../windows/windows-native-registry'
import type { GpuPreference } from '../../../shared/settings/gpu-preference'
import {
  parseWindowsGpuPreferenceState,
  planWindowsGpuPreference,
  serializeWindowsGpuPreferenceState,
  type WindowsGpuPreferenceOwnership,
  type WindowsGpuPreferenceRegistryAction
} from './windows-gpu-preference-plan'

const USER_GPU_PREFERENCES_KEY = 'Software\\Microsoft\\DirectX\\UserGpuPreferences'
const REG_EXE_TIMEOUT_MS = 5_000
// HKCU is per Windows user, not per Orca profile, so ownership lives at install level.
const STATE_FILE = 'gpu-preference-registry.json'

type SyncOptions = {
  preference: GpuPreference
  exePath: string
  userDataPath: string
}

let queue: Promise<void> = Promise.resolve()

/** Windows' per-app GPU choice overrides Chromium's switch; failures are logged, never thrown. */
export function syncWindowsGpuPreferenceRegistry(options: SyncOptions): Promise<void> {
  if (process.platform !== 'win32') {
    return Promise.resolve()
  }
  queue = queue
    .then(() => syncOnce(options))
    .catch((error: unknown) => {
      console.warn('[gpu-preference] Could not update the Windows graphics preference:', error)
    })
  return queue
}

async function syncOnce({ preference, exePath, userDataPath }: SyncOptions): Promise<void> {
  const current = readCurrentValue(exePath)
  if (current === undefined) {
    // Without the original value a later restore could not be honest, so change nothing.
    return
  }
  const statePath = join(userDataPath, STATE_FILE)
  const entries = readState(statePath)
  if (entries === null) {
    return
  }
  const plan = planWindowsGpuPreference(preference, current, entries[exePath] ?? null)
  if (plan.ownership !== null && plan.action.kind !== 'none') {
    // Record the original before overwriting it, describing the value still in the registry,
    // so neither a crash nor a failed reg.exe makes Orca's own value look like the user's.
    writeState(
      statePath,
      withOwnership(entries, exePath, { previous: plan.ownership.previous, written: current ?? '' })
    )
  }
  await applyAction(exePath, plan.action)
  writeState(statePath, withOwnership(entries, exePath, plan.ownership))
}

/** undefined = unreadable; null = no value for this exe. */
function readCurrentValue(exePath: string): string | null | undefined {
  const registry = loadWindowsNativeRegistry()
  const key = registry.getRegistryKey(registry.HK.CU, USER_GPU_PREFERENCES_KEY)
  if (!key) {
    return null
  }
  const lowerExePath = exePath.toLowerCase()
  const entry = Object.entries(key).find(([name]) => name.toLowerCase() === lowerExePath)?.[1]
  if (!entry) {
    return null
  }
  return entry.type === WINDOWS_REG_SZ && typeof entry.value === 'string' ? entry.value : undefined
}

/** Only a missing file means no ownership; a locked or corrupt one must not be overwritten. */
function readState(statePath: string): Record<string, WindowsGpuPreferenceOwnership> | null {
  let text: string
  try {
    text = readFileSync(statePath, 'utf-8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {}
    }
    console.warn('[gpu-preference] Could not read the registry ownership state:', error)
    return null
  }
  const entries = parseWindowsGpuPreferenceState(text)
  if (entries === null) {
    console.warn('[gpu-preference] The registry ownership state is unreadable; leaving it as is.')
  }
  return entries
}

function writeState(
  statePath: string,
  entries: Record<string, WindowsGpuPreferenceOwnership>
): void {
  writeFileDurableSync(
    durableWriteTempPath(statePath),
    statePath,
    serializeWindowsGpuPreferenceState(entries)
  )
}

function withOwnership(
  entries: Record<string, WindowsGpuPreferenceOwnership>,
  exePath: string,
  ownership: WindowsGpuPreferenceOwnership | null
): Record<string, WindowsGpuPreferenceOwnership> {
  const { [exePath]: _removed, ...rest } = entries
  return ownership === null ? rest : { ...rest, [exePath]: ownership }
}

async function applyAction(
  exePath: string,
  action: WindowsGpuPreferenceRegistryAction
): Promise<void> {
  if (action.kind === 'none') {
    return
  }
  const keyPath = `HKCU\\${USER_GPU_PREFERENCES_KEY}`
  const args =
    action.kind === 'set'
      ? ['add', keyPath, '/v', exePath, '/t', 'REG_SZ', '/d', action.data, '/f']
      : ['delete', keyPath, '/v', exePath, '/f']
  const result = await runProcess({
    program: windowsSystem32Binary('reg.exe'),
    args,
    timeoutMs: REG_EXE_TIMEOUT_MS
  })
  if (result.code !== 0) {
    throw new Error(`reg.exe ${args[0]} exited with ${result.code}: ${result.stderr.trim()}`)
  }
}
