import { execFile } from 'node:child_process'
import { runProcess } from '@orca/process-host'

const KEYCHAIN_COMMAND_TIMEOUT_MS = 3_000
// Timers run before I/O, so after a stall the loop needs time to deliver a finished child's output.
const PENDING_OUTPUT_GRACE_MS = 250

// Inspect item existence, keychain unlock state, and decrypt ACL without ever showing a Keychain prompt.
const SILENT_READ_ACCESS_JXA = `
ObjC.import('Foundation')
ObjC.import('Security')
const ns = (value) => ObjC.castRefToObject(value)
function run([service]) {
  const byteLen = Number(
    $.NSString.stringWithString(service).lengthOfBytesUsingEncoding($.NSUTF8StringEncoding)
  )
  const searchList = Ref()
  if (Number($.SecKeychainCopySearchList(searchList)) !== 0) return 'unknown'
  const itemRef = Ref()
  const st = Number(
    $.SecKeychainFindGenericPassword(ns(searchList[0]), byteLen, service, 0, '', null, null, itemRef)
  )
  if (st === -25300) return 'absent'
  if (st !== 0) return 'unknown'
  const itemKc = Ref()
  if (Number($.SecKeychainItemCopyKeychain(itemRef[0], itemKc)) !== 0) return 'unknown'
  const kcStatus = Ref()
  if (Number($.SecKeychainGetStatus(itemKc[0], kcStatus)) !== 0) return 'unknown'
  if ((Number(kcStatus[0]) & 1) === 0) return 'locked'
  const secApp = Ref(), secData = Ref()
  if (Number($.SecTrustedApplicationCreateFromPath('/usr/bin/security', secApp)) !== 0) return 'unknown'
  if (Number($.SecTrustedApplicationCopyData(secApp[0], secData)) !== 0) return 'unknown'
  const expectedData = ns(secData[0])
  const access = Ref()
  if (Number($.SecKeychainItemCopyAccess(itemRef[0], access)) !== 0) return 'unknown'
  const partAcls = $.SecAccessCopyMatchingACLList(access[0], ns($.kSecACLAuthorizationPartitionID))
  if (partAcls) {
    const pArr = ns(partAcls)
    if (pArr && !pArr.isNil()) {
      for (let i = 0; i < Number(pArr.count); i++) {
        const appList = Ref(), desc = Ref(), promptSel = Ref()
        if (Number($.SecACLCopyContents(pArr.objectAtIndex(i), appList, desc, promptSel)) === 0) {
          const d = desc[0] ? ns(desc[0]) : null
          const xml = d && !d.isNil() ? ObjC.unwrap(d) : null
          if (xml && !xml.includes('apple-tool:')) return 'prompt-required'
        }
      }
    }
  }
  const acls = $.SecAccessCopyMatchingACLList(access[0], ns($.kSecACLAuthorizationDecrypt))
  if (!acls) return 'prompt-required'
  const arr = ns(acls)
  if (!arr || arr.isNil()) return 'prompt-required'
  for (let i = 0; i < Number(arr.count); i++) {
    const appList = Ref(), desc = Ref(), promptSel = Ref()
    if (Number($.SecACLCopyContents(arr.objectAtIndex(i), appList, desc, promptSel)) !== 0) continue
    if ((Number(promptSel[0]) & 1) !== 0) continue
    const apps = appList[0] ? ns(appList[0]) : null
    if (!apps || apps.isNil()) return 'allowed'
    for (let j = 0; j < Number(apps.count); j++) {
      const d = Ref()
      if (
        Number($.SecTrustedApplicationCopyData(apps.objectAtIndex(j), d)) === 0 &&
        d[0] &&
        expectedData.isEqualToData(ns(d[0]))
      ) {
        return 'allowed'
      }
    }
  }
  return 'prompt-required'
}
`

type SecurityCommandResult = {
  stdout: string
  stderr: string
}

export type SecurityCommandOptions = {
  /** Pass `null` when waiting for interactive Keychain approval so `security` is not killed early. */
  timeoutMs?: number | null
  signal?: AbortSignal
}

export type MacKeychainSilentAccess =
  | 'allowed'
  | 'absent'
  | 'locked'
  | 'prompt-required'
  | 'unknown'

function parseSilentAccessResult(stdout: string): MacKeychainSilentAccess {
  switch (stdout.trim()) {
    case 'allowed':
      return 'allowed'
    case 'absent':
      return 'absent'
    case 'locked':
      return 'locked'
    case 'prompt-required':
      return 'prompt-required'
    default:
      return 'unknown'
  }
}

/** Check whether `/usr/bin/security` can read `service` without raising a macOS Keychain prompt. */
export async function probeMacKeychainSilentAccess(
  service: string,
  options?: { signal?: AbortSignal }
): Promise<MacKeychainSilentAccess> {
  if (process.platform !== 'darwin' || options?.signal?.aborted) {
    return 'unknown'
  }
  try {
    const result = await runProcess({
      program: '/usr/bin/osascript',
      args: ['-l', 'JavaScript', '-e', SILENT_READ_ACCESS_JXA, '--', service],
      timeoutMs: KEYCHAIN_COMMAND_TIMEOUT_MS,
      maxOutputBytes: 4 * 1024,
      signal: options?.signal
    })
    if (
      !result ||
      options?.signal?.aborted ||
      result.code !== 0 ||
      result.timedOut ||
      result.signal ||
      result.outputTruncated
    ) {
      return 'unknown'
    }
    return parseSilentAccessResult(result.stdout)
  } catch {
    return 'unknown'
  }
}

export function isKeychainNotFoundError(error: unknown): boolean {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
  const stderr = error && typeof error === 'object' && 'stderr' in error ? error.stderr : ''
  const errMessage = error && typeof error === 'object' && 'message' in error ? error.message : ''
  const message =
    error && typeof error === 'object'
      ? `${String(stderr ?? '')} ${String(errMessage ?? '')}`.toLowerCase()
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
export function waitForSharedKeychainRead(read: Promise<string | null>): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const cancelDeadline = startReadDeadline(KEYCHAIN_COMMAND_TIMEOUT_MS, reject)
    void read.then(resolve, reject).finally(cancelDeadline)
  })
}

function createAbortError(): Error {
  return Object.assign(new Error('security command aborted'), {
    code: 'ABORT_ERR',
    stderr: ''
  })
}

export function execSecurityCommand(
  args: string[],
  connect?: (child: ReturnType<typeof execFile>) => void,
  timeoutOrOptions?: number | SecurityCommandOptions
): Promise<SecurityCommandResult> {
  const timeoutMs =
    typeof timeoutOrOptions === 'number'
      ? timeoutOrOptions
      : timeoutOrOptions?.timeoutMs === undefined
        ? KEYCHAIN_COMMAND_TIMEOUT_MS
        : timeoutOrOptions.timeoutMs
  const signal = typeof timeoutOrOptions === 'number' ? undefined : timeoutOrOptions?.signal

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError())
      return
    }
    let settled = false
    let child: ReturnType<typeof execFile> | undefined
    const onAbort = (): void => {
      settle(() => {
        child?.kill()
        reject(createAbortError())
      })
    }
    const cancelDeadline =
      timeoutMs === null
        ? () => {}
        : startReadDeadline(timeoutMs, (error) =>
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
      cancelDeadline()
      signal?.removeEventListener('abort', onAbort)
      callback()
    }

    signal?.addEventListener('abort', onAbort, { once: true })

    // No execFile `timeout`: on expiry it discards output the child already wrote.
    try {
      child = execFile('security', args, { encoding: 'utf8' }, (error, stdout, stderr) => {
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
