import type { AutomationService } from '../automations/automation-service'
import { loadBotSubsystems } from '../runtime/construction/bot-subsystems-slot'

/** What startup, quit and the automation IPC hold of the scheduler. */
export type AutomationServiceHandle = Pick<
  AutomationService,
  'start' | 'stop' | 'externalProbePriority'
>

type ProbePriority = AutomationService['externalProbePriority']

/** The scheduler of a profile that had no automation or bot at startup; made with the bot subsystems. */
export class DeferredAutomationService implements AutomationServiceHandle {
  private service: AutomationService | null = null
  private priority: ProbePriority = null
  private running = false
  private stopped = false

  get externalProbePriority(): ProbePriority {
    return this.priority
  }

  // The IPC installs its probe lease whenever its group registers, before or after the service.
  set externalProbePriority(priority: ProbePriority) {
    this.priority = priority
    if (this.service) {
      this.service.externalProbePriority = priority
    }
  }

  /** Quit already stopped it: nothing new starts. */
  get isStopped(): boolean {
    return this.stopped
  }

  /** Runs and cancels wait for it; settles once the service, if any, is attached. */
  load(): Promise<unknown> {
    return loadBotSubsystems()
  }

  attach(service: AutomationService): void {
    this.service = service
    if (this.priority) {
      service.externalProbePriority = this.priority
    }
    if (this.running) {
      service.start()
    }
  }

  start(): void {
    this.running = true
    this.stopped = false
    this.service?.start()
  }

  stop(): void {
    this.running = false
    this.stopped = true
    this.service?.stop()
  }
}
