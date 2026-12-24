import { runProcess } from '@orca/process-host'

const PROMPT_MS = 60_000

// 2 is LAPolicyDeviceOwnerAuthentication: Touch ID or Apple Watch, else the account's password.
// Electron's own prompt needs Touch ID, which a Mac mini may not have.
const ASK = `
ObjC.import('LocalAuthentication')
function run([reason, waitMs]) {
  const context = $.LAContext.alloc.init
  if (!context.canEvaluatePolicyError(2, Ref())) return 'unsupported'
  let answer = null
  context.evaluatePolicyLocalizedReasonReply(2, reason, (ok) => {
    answer = ok ? 'confirmed' : 'refused'
  })
  const end = Date.now() + Number(waitMs)
  while (answer === null && Date.now() < end) {
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.1))
  }
  context.invalidate
  return answer || 'refused'
}`

export type OwnerAnswer = 'confirmed' | 'refused' | 'unsupported'

/**
 * Asks the system whether the owner is at this computer. Agents run as the same user and could open
 * this prompt, but not answer it.
 */
export async function confirmOwner(reason: string): Promise<OwnerAnswer> {
  if (process.platform !== 'darwin') {
    return 'unsupported'
  }
  const result = await runProcess({
    program: '/usr/bin/osascript',
    args: ['-l', 'JavaScript', '-e', ASK, reason, String(PROMPT_MS)],
    timeoutMs: PROMPT_MS + 5_000
  }).catch(() => null)
  const answer = result?.code === 0 ? result.stdout.trim() : ''
  return answer === 'confirmed' || answer === 'unsupported' ? answer : 'refused'
}
