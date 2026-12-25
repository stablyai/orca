const MAX_PROMPTS_PER_WINDOW = 8
const PROMPT_WINDOW_MS = 60_000

export type AdmittedAskpassPrompt = {
  askedAt: number
  sshPid: number | null
  prompt: string
  userAskpassAnswer?: string
}

/** Limits prompts per probe, then per minute, and spots a user's helper repeating a refused answer. */
export class SystemSshAskpassPromptWindow {
  private inProbe = true
  private prompts: AdmittedAskpassPrompt[] = []
  // Some logins ask the same prompt twice, such as two PAM stages.
  private repeatsNeededToSignIn = 1

  beginProbe(): void {
    this.inProbe = true
    this.prompts = []
    this.repeatsNeededToSignIn = 1
  }

  markConnected(): void {
    this.inProbe = false
    this.prompts = []
  }

  admit(sshPid: number | null, prompt: string): AdmittedAskpassPrompt | null {
    const now = Date.now()
    if (!this.inProbe) {
      this.prompts = this.prompts.filter(({ askedAt }) => now - askedAt < PROMPT_WINDOW_MS)
    }
    if (this.prompts.length >= MAX_PROMPTS_PER_WINDOW) {
      return null
    }
    const admitted: AdmittedAskpassPrompt = { askedAt: now, sshPid, prompt }
    this.prompts.push(admitted)
    return admitted
  }

  /** When one ssh asks again more often than sign-in needed, the host refused the last answer. */
  isRefusedAnswer(admitted: AdmittedAskpassPrompt, answer: string): boolean {
    if (admitted.sshPid === null) {
      return false
    }
    admitted.userAskpassAnswer = answer
    const repeats = this.prompts.filter(
      ({ sshPid, prompt, userAskpassAnswer }) =>
        sshPid === admitted.sshPid && prompt === admitted.prompt && userAskpassAnswer === answer
    ).length
    if (this.inProbe) {
      this.repeatsNeededToSignIn = Math.max(this.repeatsNeededToSignIn, repeats)
      return false
    }
    return repeats > this.repeatsNeededToSignIn
  }
}
