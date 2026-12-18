import { runProcess } from '@orca/process-host'

const LOCK_CHECK_TIMEOUT_MS = 3_000

// SecKeychainGetStatus reads kSecUnlockStateStatus (bit 0) without ever showing an unlock dialog.
const KEYCHAIN_LOCK_CHECK_JXA = [
  'ObjC.import("Security");',
  'function run(argv) {',
  '  var status = Ref();',
  '  var err;',
  '  if (argv.length > 0 && argv[0]) {',
  '    var ref = Ref();',
  '    err = $.SecKeychainOpen(argv[0], ref);',
  '    if (err !== 0) return "error";',
  '    err = $.SecKeychainGetStatus(ref[0], status);',
  '  } else {',
  '    err = $.SecKeychainGetStatus(null, status);',
  '  }',
  '  if (err !== 0) return "error";',
  '  return (status[0] & 1) ? "unlocked" : "locked";',
  '}'
].join('\n')

export async function readMacOSKeychainLock(
  keychainPath?: string,
  signal?: AbortSignal,
  run: typeof runProcess = runProcess
): Promise<'unlocked' | 'locked' | 'unknown' | 'timeout'> {
  if (process.platform !== 'darwin') {
    return 'unknown'
  }
  try {
    const result = await run({
      program: '/usr/bin/osascript',
      args: [
        '-l',
        'JavaScript',
        '-e',
        KEYCHAIN_LOCK_CHECK_JXA,
        ...(keychainPath ? ['--', keychainPath] : [])
      ],
      timeoutMs: LOCK_CHECK_TIMEOUT_MS,
      maxOutputBytes: 4 * 1024,
      signal
    })
    if (signal?.aborted || result.timedOut || result.signal) {
      return 'timeout'
    }
    const state = result.stdout.trim()
    return result.code === 0 && (state === 'unlocked' || state === 'locked') ? state : 'unknown'
  } catch {
    return 'timeout'
  }
}
