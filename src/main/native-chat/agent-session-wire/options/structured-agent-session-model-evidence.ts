/** One child's own word on its model, kept apart from picks. `value` is what the event carries:
 *  blank before any report, `default` once a switch the agent has not reported outdates it. */
export class StructuredAgentSessionModelEvidence {
  private current = ''
  private reports = 0

  get value(): string {
    return this.current
  }

  report(model: string | undefined): void {
    if (model) {
      this.current = model
      this.reports += 1
    }
  }

  /** The agent may have left the model it last reported. */
  withdraw(): void {
    this.current = 'default'
  }

  /** Call before the switch is sent, and the result only once the agent accepted it, with the
   *  model the agent then named, if asked. That says whether the switch changed `value`. */
  beginSwitch(): (picked: string, named?: string) => boolean {
    const reportsBefore = this.reports
    return (picked, named) => {
      // Any report meanwhile stands, even one naming the same model again.
      if (this.reports !== reportsBefore) {
        return false
      }
      const valueBefore = this.current
      if (named) {
        this.report(named)
      } else if (picked !== this.current) {
        this.withdraw()
      }
      return this.current !== valueBefore
    }
  }
}
