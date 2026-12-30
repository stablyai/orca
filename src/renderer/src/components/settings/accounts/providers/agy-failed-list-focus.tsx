import { Component, type ReactNode } from 'react'
import { ACCOUNTS_SECTION_IDS } from '../accounts-search'

type Props = { failed: boolean; children: ReactNode }
type Place = { card: Element; before: Element | null }

const NAME = '[data-account-card-primary]'

/** When the list loads after a failure, moves focus from the removed card to what took its place. */
export class AgyFailedListFocus extends Component<Props, Record<string, never>, Place | null> {
  getSnapshotBeforeUpdate(previous: Props): Place | null {
    if (!previous.failed || this.props.failed) {
      return null
    }
    const card = document.activeElement?.closest('[data-account-card]')
    return card ? { card, before: card.previousElementSibling } : null
  }

  componentDidUpdate(_props: Props, _state: Record<string, never>, place: Place | null = null) {
    if (!place || place.card.isConnected || document.activeElement !== document.body) {
      return
    }
    let row = place.before?.nextElementSibling
    while (row && !row.querySelector(NAME)) {
      row = row.nextElementSibling
    }
    const target =
      row?.querySelector<HTMLElement>(NAME) ??
      document
        .getElementById(ACCOUNTS_SECTION_IDS.antigravity)
        ?.querySelector<HTMLElement>('button:enabled')
    target?.focus({ preventScroll: true })
  }

  render() {
    return this.props.children
  }
}
