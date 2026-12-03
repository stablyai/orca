// Home's tab mark (UX design A): a theme-accent underline, shown whether or not Home is the active tab.

/** Drawn inside Home's pill tab; inset from the rounded corners so it stays inside the pill without clipping drop bars. */
export function BotHomeTabAccent(): React.JSX.Element {
  return (
    <span
      aria-hidden
      data-bot-home-accent=""
      className="pointer-events-none absolute inset-x-2 bottom-0 z-30 h-[2px] rounded-full bg-theme-accent"
    />
  )
}

/** Home's title reads heavier than its side chats', so it stands out at a glance. */
export const BOT_HOME_TAB_LABEL_CLASSES = 'font-semibold'
