import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { loadWindowsNativeRegistry, WINDOWS_REG_SZ } from '../../windows/windows-native-registry'
import type { GpuPreference } from '#shared/settings/gpu-preference'
import {
  parseWindowsGpuPreferenceState,
  planWindowsGpuPreference,
  serializeWindowsGpuPreferenceState,
  windowsGpuPreferenceStateKey,
  type WindowsGpuPreferenceOwnership,
  type WindowsGpuPreferenceRegistryAction,
  type WindowsGpuPreferenceTrigger
} from './windows-gpu-preference-plan'

const USER_GPU_PREFERENCES_KEY = 'Software\\Microsoft\\DirectX\\UserGpuPreferences'
const USER_GPU_PREFERENCES_PATH = `HKCU\\${USER_GPU_PREFERENCES_KEY}`
const REG_EXE_TIMEOUT_MS = 5_000
// HKCU is per Windows user, not per Orca profile, so ownership lives at install level.
const STATE_FILE = 'gpu-preference-registry.json'

type SyncOptions = {
  preference: GpuPreference
  trigger: WindowsGpuPreferenceTrigger
  exePath: string
  userDataPath: string
}

/** Windows' per-app GPU choice overrides Chromium's switch; run it through the sync queue. */
export function syncWindowsGpuPreferenceRegistry(options: SyncOptions): Promise<void> {
  if (process.platform !== 'win32') {
    return Promise.resolve()
  }
  return syncOnce(options)
}

async function syncOnce({
  preference,
  trigger,
  exePath,
  userDataPath
}: SyncOptions): Promise<void> {
  const current = await readCurrentValue(exePath)
  if (current === undefined) {
    // Without the original value a later restore could not be honest, so change nothing.
    return
  }
  const statePath = join(userDataPath, STATE_FILE)
  const entries = await readState(statePath)
  if (entries === null) {
    return
  }
  const stateKey = windowsGpuPreferenceStateKey(exePath)
  const plan = planWindowsGpuPreference(preference, current, entries[stateKey] ?? null, trigger)
  if (plan.ownership !== null && plan.action.kind !== 'none') {
    // Record the original and both the value in the registry and the one being written,
    // so a failed reg.exe or a crash on either side of it still recognises Orca's value.
    await writeState(
      statePath,
      withOwnership(entries, stateKey, {
        previous: plan.ownership.previous,
        written: current ?? '',
        pendingWritten: plan.ownership.written
      })
    )
  }
  await applyAction(exePath, plan.action)
  await writeState(statePath, withOwnership(entries, stateKey, plan.ownership))
}

/** undefined = unreadable; null = no value for this exe. */
async function readCurrentValue(exePath: string): Promise<string | null | undefined> {
  const registry = loadWindowsNativeRegistry()
  let key: ReturnType<typeof registry.getRegistryKey>
  try {
    key = registry.getRegistryKey(registry.HK.CU, USER_GPU_PREFERENCES_KEY)
  } catch {
    // Every app writes to this key, and one malformed value makes the addon refuse all of it.
    return queryCurrentValue(exePath)
  }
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

/** Reads only Orca's own value, whatever the other apps' values hold. */
async function queryCurrentValue(exePath: string): Promise<string | null | undefined> {
  const query = await runReg(['query', USER_GPU_PREFERENCES_PATH, '/v', exePath])
  if (query.code === 0) {
    // The flags are ASCII; anything else could be garbled by the console code page.
    return /^ {4}.* {4}REG_SZ {4}([\x20-\x7e]*)\r?$/m.exec(query.stdout)?.[1]
  }
  // reg.exe exits 1 both for an absent value and for a failure; a readable key tells them apart.
  const key = await runReg(['query', USER_GPU_PREFERENCES_PATH])
  return key.code === 0 ? null : undefined
}

function runReg(args: string[]): ReturnType<typeof runProcess> {
  return runProcess({
    program: windowsSystem32Binary('reg.exe'),
    args,
    timeoutMs: REG_EXE_TIMEOUT_MS
  })
}

/** Only a missing file means no ownership; a locked or corrupt one must not be overwritten. */
async function readState(
  statePath: string
): Promise<Record<string, WindowsGpuPreferenceOwnership> | null> {
  let text: string
  try {
    text = await readFile(statePath, 'utf-8')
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

async function writeState(
  statePath: string,
  entries: Record<string, WindowsGpuPreferenceOwnership>
): Promise<void> {
  await writeFileDurable(
    durableWriteTempPath(statePath),
    statePath,
    serializeWindowsGpuPreferenceState(entries)
  )
}

function withOwnership(
  entries: Record<string, WindowsGpuPreferenceOwnership>,
  stateKey: string,
  ownership: WindowsGpuPreferenceOwnership | null
): Record<string, WindowsGpuPreferenceOwnership> {
  const { [stateKey]: _removed, ...rest } = entries
  return ownership === null ? rest : { ...rest, [stateKey]: ownership }
}

async function applyAction(
  exePath: string,
  action: WindowsGpuPreferenceRegistryAction
): Promise<void> {
  if (action.kind === 'none') {
    return
  }
  const args =
    action.kind === 'set'
      ? ['add', USER_GPU_PREFERENCES_PATH, '/v', exePath, '/t', 'REG_SZ', '/d', action.data, '/f']
      : ['delete', USER_GPU_PREFERENCES_PATH, '/v', exePath, '/f']
  const result = await runReg(args)
  if (result.code !== 0) {
    throw new Error(`reg.exe ${args[0]} exited with ${result.code}: ${result.stderr.trim()}`)
  }
}
