/** The ring a reply jump lands with, also kept while the row holds keyboard focus. Drawn around the
 *  row; an earlier reply's hover-only actions lie in the gap below it, so the ring's lower edge
 *  crosses them only while both show. */
export const NATIVE_CHAT_ROW_LANDING_RING =
  'focus-visible:outline-none after:pointer-events-none after:absolute after:-inset-1 after:rounded-md after:ring-2 after:ring-ring after:opacity-0 data-[native-chat-reply-landed]:after:opacity-100 focus-visible:after:opacity-100'
