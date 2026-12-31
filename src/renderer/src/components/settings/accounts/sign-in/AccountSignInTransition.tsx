import { Component, createRef, type ReactNode } from 'react'
import { readPrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'

type Props = { form: ReactNode; children: ReactNode; open: boolean; finishing?: ReactNode }
type Layout = { height: number; formHeight: number; ids: Set<string | undefined> }
const timing = {
  duration: 360,
  easing: 'cubic-bezier(0.22, 0.8, 0.24, 1)',
  fill: 'backwards'
} as const

function savedRows(body: HTMLElement) {
  return Array.from(body.querySelectorAll<HTMLElement>('[data-saved-account]'))
}

/** Measure before React removes the form. The account list can arrive in a later commit. */
export class AccountSignInTransition extends Component<
  Props,
  Record<string, never>,
  Layout | null
> {
  private readonly body = createRef<HTMLDivElement>()
  private readonly slot = createRef<HTMLDivElement>()
  private readonly outline = createRef<HTMLDivElement>()
  private animations: Animation[] = []
  private pending: Layout | null = null

  getSnapshotBeforeUpdate(previous: Props): Layout | null {
    const body = this.body.current
    const form = this.slot.current?.firstElementChild
    if (!previous.open || !this.props.open || !body?.animate || (!form && !this.pending)) {
      return null
    }
    return (
      this.pending ?? {
        height: body.offsetHeight,
        formHeight: form?.getBoundingClientRect().height ?? 0,
        ids: new Set(savedRows(body).map((row) => row.dataset.savedAccount))
      }
    )
  }

  componentDidUpdate(previous: Props, _state: Record<string, never>, before: Layout | null = null) {
    const body = this.body.current
    const slot = this.slot.current
    const outline = this.outline.current
    if (!body || !slot || !outline || !this.props.open || slot.firstElementChild) {
      this.reset()
      return
    }
    if (!before?.formHeight) {
      return
    }
    const added = savedRows(body).find((row) => !before.ids.has(row.dataset.savedAccount))
    if (this.pending && !added && Boolean(previous.finishing) === Boolean(this.props.finishing)) {
      return
    }
    this.reset()
    const reduced = readPrefersReducedMotion()
    if (added && reduced) {
      return
    }
    const target = added?.getBoundingClientRect()
    const top = target ? target.top - body.getBoundingClientRect().top : 0
    // A custom order can put the incoming account below other rows. Make room at its own position.
    const inset = top > 1 && target ? target.height : 0
    const gap = before.height - body.offsetHeight + inset
    const lift = inset ? 0 : gap > 0 ? gap / 2 : gap
    // A card taller than the form shows only what the rows below have made room for.
    const hidden = inset ? '100%' : gap < 0 ? `${-gap}px` : null
    const options = { ...timing, duration: reduced ? 0 : timing.duration, delay: added ? 0 : 70 }
    const space = slot.animate([{ marginBottom: `${gap}px` }, { marginBottom: '0px' }], options)
    const shell = outline.animate(
      [
        { height: `${before.formHeight}px`, opacity: 1 },
        { height: `${inset ? 0 : (target?.height ?? 0)}px`, opacity: 0 }
      ],
      options
    )
    this.animations = [space, shell]
    if (added) {
      this.animations.push(
        added.animate(
          [
            {
              marginBottom: `-${inset}px`,
              clipPath: hidden ? `inset(0 0 ${hidden})` : 'none',
              transform: `translate(${inset ? 0 : 12}px, ${-lift}px)`,
              opacity: 0
            },
            {
              marginBottom: '0px',
              clipPath: hidden ? 'inset(0 0 0%)' : 'none',
              transform: 'translate(0, 0)',
              opacity: 1
            }
          ],
          timing
        )
      )
    } else {
      this.pending = before
      if (this.props.finishing) {
        space.pause()
        shell.pause()
      }
    }
    space.onfinish = () => this.reset()
  }

  componentWillUnmount() {
    this.reset()
  }

  private reset() {
    this.pending = null
    for (const animation of this.animations) {
      animation.onfinish = null
      animation.cancel()
    }
    this.animations.length = 0
  }

  render() {
    return (
      <div ref={this.body} className="relative flow-root">
        <div ref={this.slot} className="flow-root">
          {this.props.form}
        </div>
        <div
          ref={this.outline}
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 flex items-center overflow-hidden rounded-lg border border-border bg-muted/30 opacity-0"
        >
          {this.props.finishing}
        </div>
        {this.props.children}
      </div>
    )
  }
}
