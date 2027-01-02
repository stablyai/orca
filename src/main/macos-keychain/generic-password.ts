import { execFile } from 'node:child_process'

const KEYCHAIN_COMMAND_TIMEOUT_MS = 3_000
// Timers run before I/O, so after a stall the loop needs time to deliver a finished child's output.
const PENDING_OUTPUT_GRACE_MS = 250

type SecurityCommandResult = {
  stdout: string
  stderr: string
}

export function isKeychainNotFoundError(error: unknown): boolean {
  const code =
    error && typeof error === 'object' && 'code' in error
      ? (error as { code?: unknown }).code
      : undefined
  const message =
    error && typeof error === 'object'
      ? `${String((error as { stderr?: unknown }).stderr ?? '')} ${String(
          (error as { message?: unknown }).message ?? ''
        )}`.toLowerCase()
      : String(error).toLowerCase()
  return code === 44 || message.includes('could not be found') || message.includes('not be found')
}

function startReadDeadline(timeoutMs: number, onTimeout: (error: Error) => void): () => void {
  let timer = setTimeout(() => {
    timer = setTimeout(() => {
      onTimeout(
        Object.assign(new Error(`security timed out after ${timeoutMs}ms`), {
          code: 'ETIMEDOUT',
          stderr: ''
        })
      )
    }, PENDING_OUTPUT_GRACE_MS)
  }, timeoutMs)
  return () => clearTimeout(timer)
}

/** Stops this caller's wait without killing the `security` process behind a shared read. */
export function waitForSharedKeychainRead<T>(
  read: Promise<T>,
  timeoutMs = KEYCHAIN_COMMAND_TIMEOUT_MS
): Promise<T> {
  return new Promise((resolve, reject) => {
    const cancelDeadline = startReadDeadline(timeoutMs, reject)
    void read.then(resolve, reject).finally(cancelDeadline)
  })
}

export function execSecurityCommand(
  args: string[] | 'interactive-read',
  connect?: (child: ReturnType<typeof execFile>) => void,
  keychainCommandTimeoutMs = KEYCHAIN_COMMAND_TIMEOUT_MS
): Promise<SecurityCommandResult> {
  return new Promise((resolve, reject) => {
    let settled = false
    let child: ReturnType<typeof execFile> | undefined
    // A question left open must not outlive Orca, whose timer would have ended it.
    const kill = () => child?.kill()
    if (args === 'interactive-read' || args[0] === 'find-generic-password') {
      process.once('exit', kill)
    }
    const cancelDeadline = startReadDeadline(keychainCommandTimeoutMs, (error) =>
      settle(() => {
        child?.kill()
        reject(error)
      })
    )

    const settle = (callback: () => void): void => {
      if (settled) {
        return
      }
      settled = true
      process.off('exit', kill)
      cancelDeadline()
      callback()
    }

    // No execFile `timeout`: on expiry it discards output the child already wrote.
    try {
      const argv = args === 'interactive-read' ? ['-i'] : args
      child = execFile('security', argv, { encoding: 'utf8' }, (error, stdout, stderr) => {
        if (error) {
          settle(() => reject(Object.assign(error, { stdout, stderr })))
          return
        }
        settle(() => resolve({ stdout, stderr }))
      })
      connect?.(child)
    } catch (error) {
      child?.kill()
      settle(() => reject(error))
    }
  })
}

export async function readKeychainPassword(
  service: string,
  account: string,
  timeoutMs = KEYCHAIN_COMMAND_TIMEOUT_MS
): Promise<string | null> {
  if (process.platform !== 'darwin') {
    return null
  }
  try {
    const { stdout } = await execSecurityCommand(
      ['find-generic-password', '-s', service, '-a', account, '-w'],
      undefined,
      timeoutMs
    )
    if (stdout.trim()) {
      return stdout.trim()
    }
    throw new Error(`Could not read macOS Keychain item ${service}/${account}.`)
  } catch (error) {
    if (isKeychainNotFoundError(error)) {
      return null
    }
    throw error
  }
}
