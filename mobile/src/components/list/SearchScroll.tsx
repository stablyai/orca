import { Component, type RefObject } from 'react'
import { readListPlace, showListPlace, type ListPlace, type ScrollableList } from './list-place'

type Props = {
  query: string
  list: RefObject<ScrollableList | null>
  /** The rows on screen still answer an earlier search, so a cleared one is not over yet. */
  rowsPending?: boolean
}

const isWhole = ({ query, rowsPending }: Props) => !query.trim() && !rowsPending

/** Goes after a list with a search: matches start at the top, and ending the search returns the list to its old place. */
export class SearchScroll extends Component<Props> {
  before: { list: ScrollableList; place: ListPlace } | null = null

  // Only a snapshot reads the place before the shorter list clamps it.
  override getSnapshotBeforeUpdate(previous: Props): null {
    if (this.props.query.trim() && isWhole(previous)) {
      const list = this.props.list.current
      this.before = list && { list, place: readListPlace(list) }
    }
    return null
  }

  override componentDidUpdate(previous: Props): void {
    const query = this.props.query.trim()
    const list = this.props.list.current
    if (query) {
      if (query !== previous.query.trim()) {
        list?.getScrollResponder()?.scrollTo({ y: 0, animated: false })
      }
    } else if (isWhole(this.props) && !isWhole(previous)) {
      if (list && this.before?.list === list) {
        showListPlace(list, this.before.place)
      }
      this.before = null
    }
  }

  override render(): null {
    return null
  }
}
