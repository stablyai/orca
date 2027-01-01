import { Component } from 'react'

type Props<Value, Seen> = {
  value: Value
  /** Runs while the screen still shows `from`. Its answer, if any, reaches `onAfter` once `to` is drawn but not painted. */
  onBefore: (from: Value, to: Value) => Seen | null
  onAfter: (seen: Seen) => void
}

/** Lets a parent read the page in the commit that changes it, just before the change. */
export class BeforeChange<Value, Seen> extends Component<Props<Value, Seen>> {
  getSnapshotBeforeUpdate(previous: Props<Value, Seen>): Seen | null {
    return this.props.onBefore(previous.value, this.props.value)
  }

  componentDidUpdate(_props: Props<Value, Seen>, _state: unknown, seen: Seen | null): void {
    if (seen !== null) {
      this.props.onAfter(seen)
    }
  }

  render(): null {
    return null
  }
}
