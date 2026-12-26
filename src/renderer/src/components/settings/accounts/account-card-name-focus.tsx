import { Component, createRef, type ReactNode } from 'react'

type Props = { className?: string; children: ReactNode }

const NAME = '[data-account-card-primary]'

/** Keeps focus on the card's name when React rebuilds it, as when usage details make it a button. */
export class AccountCardNameFocus extends Component<Props, Record<string, never>, Element | null> {
  private readonly container = createRef<HTMLDivElement>()

  getSnapshotBeforeUpdate(): Element | null {
    const active = document.activeElement
    return active?.matches(NAME) && this.container.current?.contains(active) ? active : null
  }

  componentDidUpdate(_props: Props, _state: Record<string, never>, focused: Element | null) {
    if (focused && !focused.isConnected && document.activeElement === document.body) {
      this.container.current?.querySelector<HTMLElement>(NAME)?.focus({ preventScroll: true })
    }
  }

  render() {
    return (
      <div ref={this.container} className={this.props.className}>
        {this.props.children}
      </div>
    )
  }
}
