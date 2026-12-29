import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'

/** One line of muted words, in the type around it, with a bright band sweeping over them.
 *  Moved by the compositor alone. */
export function TextSweep({ text }: { text: string }): React.JSX.Element {
  return (
    <span
      ref={observeOffscreenAnimation}
      className="relative block w-fit max-w-full overflow-hidden text-muted-foreground"
    >
      <span className="block truncate">{text}</span>
      <span aria-hidden className="sweep-band">
        <span className="sweep-words" data-text={text} />
      </span>
    </span>
  )
}
