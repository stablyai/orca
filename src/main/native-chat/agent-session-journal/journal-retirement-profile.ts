import type { AgentSessionResumeTrigger } from '../../../shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import { findOrcadProfileLock } from '../../orcad/instance-lock/orcad-instance-lock-hold'
import { JournalRetirementCancelledError } from './journal-retirement-permit'

export class JournalRetirementProfile {
  private readonly stopped = new AbortController()
  readonly signal = this.stopped.signal
  readonly permit = new Int32Array(new SharedArrayBuffer(4))
  private ownsProfile: () => boolean = () => false
  private unsubscribe?: () => void
  private attempt: 'proof' | 'quit-diagnostic' | undefined
  binding?: Promise<void>

  constructor(directory: string, ownsProfile?: () => boolean) {
    if (ownsProfile) {
      this.ownsProfile = ownsProfile
    } else {
      this.binding = this.bind(directory).finally(() => {
        this.binding = undefined
      })
    }
  }

  private async bind(directory: string): Promise<void> {
    const profile = await findOrcadProfileLock(directory)
    if (!profile || this.signal.aborted) {
      return
    }
    this.ownsProfile = profile.ownsProfile
    const unsubscribe = profile.onEnd(this.permit, () => {
      this.finishAttempt()
      this.stop()
    })
    if (this.signal.aborted) {
      unsubscribe()
    } else {
      this.unsubscribe = unsubscribe
    }
  }

  admit(): boolean {
    if (this.signal.aborted || !this.ownsProfile()) {
      return false
    }
    Atomics.store(this.permit, 0, 1)
    return true
  }

  startProof(): void {
    this.attempt = 'proof'
  }

  get interrupted(): boolean {
    return this.attempt === 'quit-diagnostic'
  }

  admitInterrupted = (): boolean => {
    if (!this.interrupted) {
      return false
    }
    this.finishAttempt()
    return true
  }

  finishAttempt(): void {
    this.attempt = undefined
    if (this.signal.aborted) {
      this.unsubscribe?.()
      this.unsubscribe = undefined
    }
  }

  stop(trigger?: AgentSessionResumeTrigger): void {
    if (this.signal.aborted) {
      return
    }
    Atomics.store(this.permit, 0, 0)
    this.attempt = trigger && this.attempt === 'proof' ? 'quit-diagnostic' : undefined
    if (!this.attempt) {
      this.unsubscribe?.()
      this.unsubscribe = undefined
    }
    this.stopped.abort(new JournalRetirementCancelledError())
  }
}
