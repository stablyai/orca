import { execFile } from 'node:child_process'

const KEYCHAIN_COMMAND_TIMEOUT_MS = 3_000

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

export function execSecurityCommand(
  args: string[],
  connect?: (child: ReturnType<typeof execFile>) => void,
  keychainCommandTimeoutMs = KEYCHAIN_COMMAND_TIMEOUT_MS
): Promise<SecurityCommandResult> {
  return new Promise((resolve, reject) => {
    let settled = false
    let child: ReturnType<typeof execFile> | undefined
    // execFile's completion can report empty buffers for a child that exited during an
    // event-loop stall, so the streamed chunks back up the callback arguments.
    const streamed = { stdout: '', stderr: '' }
    const timer = setTimeout(() => {
      if (settled) {
        return
      }
      // A stalled loop can expire this timer before the finished child's queued exit callback
      // runs; yield one turn of the loop so the completed read settles before we kill it.
      setImmediate(() => {
        if (settled) {
          return
        }
        settled = true
        child?.kill()
        reject(
          Object.assign(new Error(`security timed out after ${keychainCommandTimeoutMs}ms`), {
            code: 'ETIMEDOUT',
            stderr: streamed.stderr
          })
        )
      })
    }, keychainCommandTimeoutMs)

    const settle = (callback: () => void): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      callback()
    }

    const text = (fromCallback: string | Buffer, fromStream: string): string => {
      const callbackText = String(fromCallback)
      return callbackText.length > 0 ? callbackText : fromStream
    }

    try {
      child = execFile(
        'security',
        args,
        { timeout: keychainCommandTimeoutMs },
        (error, stdout, stderr) => {
          const stdoutText = text(stdout, streamed.stdout)
          const stderrText = text(stderr, streamed.stderr)
          if (error) {
            settle(() =>
              reject(
                Object.assign(error, {
                  stdout: stdoutText,
                  stderr: stderrText
                })
              )
            )
            return
          }
          settle(() => resolve({ stdout: stdoutText, stderr: stderrText }))
        }
      )
      child.stdout?.on('data', (chunk: Buffer) => {
        streamed.stdout += String(chunk)
      })
      child.stderr?.on('data', (chunk: Buffer) => {
        streamed.stderr += String(chunk)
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
