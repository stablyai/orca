/**
 * One order for every answer the settings screen shows: a read ranks from when it is sent, a
 * write's guess and reply from when they are shown (the host builds the reply after applying the
 * write). An answer outranked by one that already landed is stale.
 */
export function createAnswerOrder() {
  let sent = 0
  let landed = 0
  return {
    landNow: (): void => {
      landed = ++sent
    },
    beginRead: () => {
      const order = ++sent
      return {
        current: (): boolean => order >= landed,
        land: (): void => {
          landed = order
        }
      }
    }
  }
}
