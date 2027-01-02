/** Which of several overlapping answers about one thing may be shown: never one asked for before what
 *  is shown, nor before a change that has been made since. */
export class NewestAnswer {
  private asked = 0
  private settled = 0

  /** Call when asking; the result says, once the answer is there, whether it may be shown. */
  ask(): () => boolean {
    const mine = ++this.asked
    return () => {
      if (mine <= this.settled) {
        return false
      }
      this.settled = mine
      return true
    }
  }

  /** A change starts, or its answer is there: whatever was asked until now is older. */
  changed(): void {
    this.settled = this.asked
  }
}
