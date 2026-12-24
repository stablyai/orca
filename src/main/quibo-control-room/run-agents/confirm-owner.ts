import { userInfo } from 'node:os'
import { runProcess } from '@orca/process-host'

const CHECK_MS = 15_000
const FREE_TRIES = 3
const FIRST_WAIT_MS = 30_000
const LONGEST_WAIT_MS = 15 * 60_000

// Asks the local user directory, so it opens no window and works while the screen is locked.
// 0x2201 is kODNodeTypeLocalNodes. The bridge crashes when it is given somewhere to put the error.
const CHECK = `
ObjC.import('OpenDirectory')
function run() {
  const input = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
  const { user, password } = JSON.parse($.NSString.alloc.initWithDataEncoding(input, 4).js)
  const node = $.ODNode.nodeWithSessionTypeError($.ODSession.defaultSession, 0x2201, $())
  if (node.isNil()) return 'unsupported'
  const type = 'dsRecTypeStandard:Users'
  const record = node.recordWithRecordTypeNameAttributesError(type, user, $(), $())
  if (record.isNil()) return 'unsupported'
  return record.verifyPasswordError(password, $()) === true ? 'confirmed' : 'refused'
}`

export type OwnerAnswer = 'confirmed' | 'refused' | 'unsupported' | { waitMs: number }

let wrong = 0
let blockedUntil = 0

/**
 * Whether this is the password of the computer's user. Agents run as the same user and can drive
 * this app, but do not know it. The password only travels through the check's standard input.
 */
export async function confirmOwner(password: string): Promise<OwnerAnswer> {
  if (process.platform !== 'darwin') {
    return 'unsupported'
  }
  const waitMs = blockedUntil - Date.now()
  if (waitMs > 0) {
    return { waitMs }
  }
  const result = await runProcess({
    program: '/usr/bin/osascript',
    args: ['-l', 'JavaScript', '-e', CHECK],
    input: JSON.stringify({ user: userInfo().username, password }),
    timeoutMs: CHECK_MS
  }).catch(() => null)
  const answer = result?.code === 0 ? result.stdout.trim() : ''
  if (answer === 'confirmed') {
    wrong = 0
    return 'confirmed'
  }
  if (answer !== 'refused') {
    return 'unsupported'
  }
  wrong += 1
  if (wrong >= FREE_TRIES) {
    blockedUntil = Date.now() + Math.min(FIRST_WAIT_MS * 2 ** (wrong - FREE_TRIES), LONGEST_WAIT_MS)
  }
  return 'refused'
}
