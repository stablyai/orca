/** A record store holding no chats, for status feeds that only carry child work. */
export const EMPTY_STATUS_FEED_STORE = {
  getConversation: () => null,
  replacedRuntime: () => undefined,
  listConversations: () => [],
  isSessionTabRetired: () => false,
  isSessionTabVisible: () => false,
  isSessionInBackground: () => false,
  onRecordsChanged: () => () => {}
}
