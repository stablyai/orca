import { Component, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { View, type HostInstance } from 'react-native'
import { readRowTops, slideRows, type ListRows } from './list-moves'

type Props = {
  rows: ListRows
  /** The list's data: a new one is a change to move the rows for. */
  data: unknown
  /** Set while the list is being put in place, so its rows land where they belong. */
  still?: RefObject<boolean>
}

/** Goes after a list, whose rows are each in a `ListMovesRow`: a change slides them instead of jumping. */
export class ListMoves extends Component<Props> {
  // Only a snapshot reads where the rows were drawn before the change.
  override getSnapshotBeforeUpdate(previous: Props): ReadonlyMap<string, number> | null {
    return previous.data === this.props.data || this.props.still?.current
      ? null
      : readRowTops(this.props.rows)
  }

  override componentDidUpdate(
    _previous: Props,
    _state: unknown,
    before: ReadonlyMap<string, number> | null
  ): void {
    if (before) {
      slideRows(this.props.rows, before)
    }
  }

  override render(): null {
    return null
  }
}

export function ListMovesRow({
  id,
  rows,
  children
}: {
  id: string
  rows: ListRows
  children: ReactNode
}) {
  const ref = useRef<HostInstance>(null)
  useLayoutEffect(() => {
    const node = ref.current
    rows.set(id, node)
    return () => {
      if (rows.get(id) === node) {
        rows.delete(id)
      }
    }
  }, [id, rows])
  return <View ref={ref}>{children}</View>
}
