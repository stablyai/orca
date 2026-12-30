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

  /** Call before the switch is sent, and the result only once the agent accepted it; that says
   *  whether the switch changed `value`. */
  beginSwitch(): (picked: string) => boolean {
    const valueBefore = this.current
    const reportsBefore = this.reports
    return (picked) => {
      // Any report meanwhile stands, even one naming the same model again.
      if (this.reports === reportsBefore && picked !== this.current) {
        this.current = 'default'
      }
      return this.current !== valueBefore
    }
  }
}
