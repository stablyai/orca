// Ids grow per session; the store's consumed id only moves forward, so an older act never wakes later.
let lastOpenAct = 0

/** A user's open of a GitHub item (click, Cmd+J, Back/Forward): its dialog may wake once for it (E9). */
export function nextGitHubItemOpenAct(): number {
  lastOpenAct += 1
  return lastOpenAct
}
