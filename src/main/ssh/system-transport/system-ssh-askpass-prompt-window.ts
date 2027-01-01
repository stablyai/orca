import { digestAskpassAnswer } from '../authentication/refused-askpass-answers'
import { SSH_CREDENTIAL_TIMEOUT_MS } from '../connection/ssh-connection-timing'

const MAX_PROMPTS_PER_WINDOW = 8
const PROMPT_WINDOW_MS = 60_000

export type AdmittedAskpassPrompt = {
  askedAt: number
  sshPid: number | null
  prompt: string
}

type UserAskpassAnswer = {
  answeredAt: number
  sshPid: number
  digest: string
}

/** Limits prompts per probe, then per minute, and spots a user's helper repeating a refused answer. */
export class SystemSshAskpassPromptWindow {
  private inProbe = true
  private prompts: AdmittedAskpassPrompt[] = []
  private userAskpassAnswers: UserAskpassAnswer[] = []
  // Some logins ask the same prompt twice, such as two PAM stages. Only a prompt the probe answered has a known count.
  private repeatsNeededToSignIn = new Map<string, number>()

  beginProbe(): void {
    this.inProbe = true
    this.prompts = []
    this.userAskpassAnswers = []
    this.repeatsNeededToSignIn.clear()
  }

  markConnected(): void {
    this.inProbe = false
    this.prompts = []
    this.userAskpassAnswers = []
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
  isRefusedAnswer({ sshPid, prompt }: AdmittedAskpassPrompt, answer: string): boolean {
    if (sshPid === null) {
      return false
    }
    const now = Date.now()
    if (!this.inProbe) {
      // The helper may take the whole credential timeout before it repeats an answer.
      this.userAskpassAnswers = this.userAskpassAnswers.filter(
        ({ answeredAt }) => now - answeredAt < 2 * SSH_CREDENTIAL_TIMEOUT_MS
      )
    }
    const digest = digestAskpassAnswer(prompt, answer)
    this.userAskpassAnswers.push({ answeredAt: now, sshPid, digest })
    const repeats = this.userAskpassAnswers.filter(
      (previous) => previous.sshPid === sshPid && previous.digest === digest
    ).length
    const needed = this.repeatsNeededToSignIn.get(prompt)
    if (this.inProbe) {
      this.repeatsNeededToSignIn.set(prompt, Math.max(needed ?? 1, repeats))
      return false
    }
    return needed !== undefined && repeats > needed
  }
}
