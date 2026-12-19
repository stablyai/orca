import { runProcess } from '@orca/process-host'
import { runProcessSpecOnPosixWorkerStrict } from '../git/command-runner/process-capture/strict-posix-worker-run'

// osascript JXA teardown can stall ~5.5s on macOS hosts with mounted SMB/NFS volumes (#74116).
const KEYCHAIN_LOCK_CHECK_TIMEOUT_MS = 8_000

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
  delayedThresholdMs: number
}): Promise<MacOSKeychainLockResult> {
  const { keychainPath, signal, strict = false, delayedThresholdMs } = options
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
      timeoutMs: KEYCHAIN_LOCK_CHECK_TIMEOUT_MS,
      maxOutputBytes: 4 * 1024,
      signal
    })
    if (signal?.aborted) {
      return { state: 'timeout', delayed: false }
    }
    const output = result.stdout.trim()
    if (result.timedOut || result.signal) {
      return {
        state: output === 'unlocked' || output === 'locked' ? output : 'timeout',
        delayed: true
      }
    }
    const delayed = Date.now() - startedAt >= delayedThresholdMs
    return { state: result.code === 0 && output === 'unlocked' ? 'unlocked' : 'locked', delayed }
  } catch {
    return { state: 'timeout', delayed: false }
  }
}
