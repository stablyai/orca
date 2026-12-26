import { runProcess } from '@orca/process-host'
import { runProcessSpecOnPosixWorkerStrict } from '../../git/command-runner/process-capture/strict-posix-worker-run'

// Attribute reads raise no dialog, so they answer quickly or not at all.
export const ATTRIBUTE_READ_WAIT_MS = 3_000
// osascript JXA teardown can stall ~5.5s on macOS hosts with mounted SMB/NFS volumes (#74116).
export const KEYCHAIN_LOCK_CHECK_TIMEOUT_MS = 8_000

// SecKeychainGetStatus reads kSecUnlockStateStatus (bit 0) without ever showing an unlock dialog.
const KEYCHAIN_LOCK_CHECK_JXA =
  'ObjC.import("Security");function run(a){var s=Ref(),e;if(a.length>0&&a[0]){var r=Ref();e=$.SecKeychainOpen(a[0],r);if(e!==0)return"error";e=$.SecKeychainGetStatus(r[0],s)}else{e=$.SecKeychainGetStatus(null,s)}if(e!==0)return"error";return(s[0]&1)?"unlocked":"locked"}'

export type MacOSKeychainLockResult = {
  state: 'unlocked' | 'locked' | 'timeout'
  delayed: boolean
}

export async function readMacOSKeychainLock(options: {
  keychainPath?: string
  signal?: AbortSignal
  strict?: boolean
  timeoutMs?: number
  delayedThresholdMs?: number
}): Promise<MacOSKeychainLockResult> {
  const {
    keychainPath,
    signal,
    strict = false,
    timeoutMs = ATTRIBUTE_READ_WAIT_MS,
    delayedThresholdMs = ATTRIBUTE_READ_WAIT_MS
  } = options
  const startedAt = Date.now()
  try {
    const result = await (strict ? runProcessSpecOnPosixWorkerStrict : runProcess)({
      program: '/usr/bin/osascript',
      args: [
        '-l',
        'JavaScript',
        '-e',
        KEYCHAIN_LOCK_CHECK_JXA,
        ...(keychainPath ? ['--', keychainPath] : [])
      ],
      timeoutMs,
      maxOutputBytes: 4 * 1024,
      signal
    })
    if (signal?.aborted || result.timedOut || result.signal) {
      return { state: 'timeout', delayed: false }
    }
    const output = result.stdout.trim()
    const delayed = Date.now() - startedAt >= delayedThresholdMs
    return { state: result.code === 0 && output === 'unlocked' ? 'unlocked' : 'locked', delayed }
  } catch {
    return { state: 'timeout', delayed: false }
  }
}
