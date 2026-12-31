import { Component, type RefObject } from 'react'
import { StyleSheet, View } from 'react-native'
import { createListMotion } from './list-moves'

type Props = {
  /** What the list draws: another one is a change to move its rows for. None: its rows just swap, as
   *  search results do. */
  data: unknown
  /** The rows are beside this, not in a list just before it. */
  inline?: boolean
  /** Set while the list is being put in place, so its rows land where they belong. */
  still?: RefObject<boolean>
}

/**
 * Goes right after a list, or after plain rows as `inline`: when `data` changes, rows that moved slide to
 * their place, new ones fade in and the ones that left fold away. Only what is on screen moves.
 */
export class ListMoves extends Component<Props> {
  private readonly motion = createListMotion(this.props.inline === true)

  // Only a snapshot sees where the rows were drawn before the change.
  override getSnapshotBeforeUpdate(previous: Props): boolean {
    const { data, still } = this.props
    const moves =
      this.motion !== null &&
      previous.data !== data &&
      previous.data !== undefined &&
      data !== undefined &&
      !still?.current
    if (moves) {
      this.motion?.read()
    }
    return moves
  }

  override componentDidUpdate(_previous: Props, _state: unknown, moves: boolean): void {
    if (moves) {
      this.motion?.play()
    }
  }

  override componentWillUnmount(): void {
    this.motion?.stop()
  }

  override render() {
    return this.motion ? <View ref={this.motion.mark} style={styles.mark} /> : null
  }
}

const styles = StyleSheet.create({ mark: { display: 'none' } })
