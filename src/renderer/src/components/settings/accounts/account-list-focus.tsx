import { Component, type ReactNode } from 'react'

type Props = { children: ReactNode }

/** Keeps focus on an account when switching between plain and sortable rows rebuilds its card. */
export class AccountListFocus extends Component<Props, Record<string, never>, HTMLElement | null> {
  getSnapshotBeforeUpdate(): HTMLElement | null {
    return document.activeElement?.closest<HTMLElement>('[data-saved-account]') ?? null
  }

  componentDidUpdate(_props: Props, _state: Record<string, never>, card: HTMLElement | null) {
    const id = card?.dataset.savedAccount
    if (!id || card.isConnected || document.activeElement !== document.body) {
      return
    }
    document
      .querySelector<HTMLElement>(
        `[data-saved-account="${CSS.escape(id)}"] [data-account-card-primary]`
      )
      ?.focus({ preventScroll: true })
  }

  render() {
    return this.props.children
  }
}
