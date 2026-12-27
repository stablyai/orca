/** A held header's distance from the transcript's top edge, as much as from the row above it. */
const EDGE_GAP_PX = 16

/** Where a held header rests below the transcript's top: under the bot's name pill, or a row gap down. */
export function nativeChatTranscriptTopClearance(scroller: HTMLElement): number {
  const pill = scroller
    .closest('.native-chat-appearance')
    ?.querySelector('.pane-title-bar > [data-bot-home-banner]')
  const box = pill?.getBoundingClientRect()
  return box && box.height > 0
    ? Math.max(EDGE_GAP_PX, Math.round(box.bottom - scroller.getBoundingClientRect().top + 8))
    : EDGE_GAP_PX
}
