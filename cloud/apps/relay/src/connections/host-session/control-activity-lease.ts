// The control's activity lease in the assignment store, and when its next renewal is due.
export class ControlActivityLease {
  private lastAttempt = 0
  private lastCompletedAttempt = 0

  constructor(
    // Null for a control admitted from memory until a flip back registers it.
    private currentActivityId: string | null,
    private renewalDueAt: number
  ) {}

  get activityId(): string | null {
    return this.currentActivityId
  }

  adopt(activityId: string): void {
    this.currentActivityId = activityId
  }

  scheduleRenewal(dueAt: number): void {
    this.renewalDueAt = dueAt
  }

  renewalDue(now: number): boolean {
    return now >= this.renewalDueAt
  }

  startRenewal(): number {
    return ++this.lastAttempt
  }

  // False once this or a later attempt has completed.
  awaitsRenewal(attempt: number): boolean {
    return attempt > this.lastCompletedAttempt
  }

  completeRenewal(attempt: number, nextDueAt: number): void {
    this.lastCompletedAttempt = attempt
    this.renewalDueAt = nextDueAt
  }
}
