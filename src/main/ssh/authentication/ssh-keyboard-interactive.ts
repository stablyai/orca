import type { Prompt } from 'ssh2'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import type { SshConnectionCallbacks } from '../connection/ssh-connection-callbacks'

// Route password challenges through cached-password auth; other MFA prompts require fresh human answers.
const PASSWORD_PROMPT = /password/i
// Never auto-answer OTP with cached password: repeated reconnects can exhaust MFA attempts or lock accounts.
// A notice line such as "Verification code accepted." above the question does not ask for a code.
const ONE_TIME_PROMPT = /one.?time|otp|verification\s+code(?![^\n]*\n\s*\S)/i
const NEW_PASSWORD_PROMPT = /\bnew\s+(\S+\s+)?password/i
// Login prompts use these words too ("Re-enter password:"), so they only count once a new password was typed.
const CONFIRM_PASSWORD_PROMPT =
  /\b(?:retype|re-?enter|repeat|confirm|verify)\b.*password|password\s*(?:\(\s*)?(?:again|confirm)/i
// Listed words only: an unknown wording asks the user instead of sending the old password to a change prompt.
const PLAIN_LOGIN_QUESTION =
  /^(?:(?:please|enter|type|your|current|login|account|unix|\S+'s)\s+)*password(?:\s+for\s+\S+)?\s*:?$/i
// Bound host-controlled text before password-change matching or showing credential UI.
const PROMPT_DETAIL_MAX = 4_096

type KeyboardInteractivePromptKind = 'login-password' | 'password-change' | 'other'

function classifyKeyboardInteractivePrompt(
  prompt: Prompt,
  state: KeyboardInteractiveSession['state']
): KeyboardInteractivePromptKind {
  if (
    prompt.echo === true ||
    !PASSWORD_PROMPT.test(prompt.prompt) ||
    ONE_TIME_PROMPT.test(prompt.prompt)
  ) {
    return 'other'
  }
  // sshd puts PAM notices above the question; "set a new password at ..." there is not a password change.
  const text = prompt.prompt.trimEnd()
  const question = sliceAtCodeUnitLimit(text.slice(text.lastIndexOf('\n') + 1), PROMPT_DETAIL_MAX)
  const newPasswordTyped = state.unprovenNewPassword !== null
  if (newPasswordTyped && CONFIRM_PASSWORD_PROMPT.test(question)) {
    return 'password-change'
  }
  const newPasswordMatch = NEW_PASSWORD_PROMPT.exec(question)
  if (!newPasswordMatch) {
    return 'login-password'
  }
  // A change follows the login password, so wording seen after it is never a notice or a host label.
  if (newPasswordTyped || state.passwordAutoAnswered) {
    return 'password-change'
  }
  // "New York password:" reads like "New UNIX password:".
  const labelled = newPasswordMatch[1] !== undefined
  // "New password policy in effect. Password:" has a notice before the question.
  const finalSentence = question.split(/[.!?]\s+/).at(-1) ?? question
  return labelled || PLAIN_LOGIN_QUESTION.test(finalSentence) ? 'login-password' : 'password-change'
}

export function formatKeyboardInteractivePromptDetail(
  instructions: string,
  promptText: string
): string {
  const trimmedInstructions = instructions.trim()
  const trimmedPrompt = promptText.trim()
  const detail =
    !trimmedInstructions || !trimmedPrompt
      ? trimmedInstructions || trimmedPrompt
      : `${trimmedInstructions}\n${trimmedPrompt}`
  return sliceAtCodeUnitLimit(detail, PROMPT_DETAIL_MAX)
}

export type KeyboardInteractiveSession = {
  targetId: string
  hostDetail: string
  requestCredential: SshConnectionCallbacks['onCredentialRequest']
  getCachedPassword: () => string | null
  setCachedPassword: (value: string | null) => void
  markCachedPasswordRejected: () => void
  markCancelled: () => void
  isCancelled: () => boolean
  state: {
    // Auto-answer cached password once per attempt; repeated challenge proves refusal and must prompt again.
    passwordAutoAnswered: boolean
    // Latest password-change answer; it becomes the login password only if this handshake authenticates.
    unprovenNewPassword: string | null
  }
}

// Null means no usable answers; send none so normal authentication failure handling resumes.
export async function collectKeyboardInteractiveResponses(
  session: KeyboardInteractiveSession,
  instructions: string,
  prompts: Prompt[],
  onPromptStart?: () => void
): Promise<string[] | null> {
  if (session.isCancelled()) {
    return null
  }
  // Missing prompter is no user decline; do not suppress remaining passphrase/password rungs.
  if (!session.requestCredential) {
    return null
  }
  const responses: string[] = []
  for (const prompt of prompts) {
    onPromptStart?.()
    const promptKind = classifyKeyboardInteractivePrompt(prompt, session.state)
    if (promptKind === 'password-change') {
      // The old password is expiring; replaying it on reconnect risks lockout before the user is asked.
      session.setCachedPassword(null)
      // A password entered after a failed change is new, so it may answer the next login prompt.
      session.state.passwordAutoAnswered = false
    }
    const value =
      promptKind === 'login-password'
        ? await answerPasswordPrompt(session)
        : await session.requestCredential(
            session.targetId,
            'keyboard-interactive',
            formatKeyboardInteractivePromptDetail(instructions, prompt.prompt),
            prompt.echo
          )
    if (session.isCancelled()) {
      return null
    }
    if (value == null) {
      session.markCancelled()
      return null
    }
    if (promptKind === 'password-change') {
      session.state.unprovenNewPassword = value
    }
    responses.push(value)
  }
  return responses
}

async function answerPasswordPrompt(
  session: KeyboardInteractiveSession
): Promise<string | null | undefined> {
  const cached = session.getCachedPassword()
  if (cached != null && !session.state.passwordAutoAnswered) {
    session.state.passwordAutoAnswered = true
    return cached
  }
  if (cached != null) {
    session.markCachedPasswordRejected()
  }
  const value = await session.requestCredential?.(session.targetId, 'password', session.hostDetail)
  if (session.isCancelled()) {
    return null
  }
  if (value == null) {
    return value
  }
  session.state.passwordAutoAnswered = true
  session.state.unprovenNewPassword = null
  if (value) {
    session.setCachedPassword(value)
  }
  return value
}
