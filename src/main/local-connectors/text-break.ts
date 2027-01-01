/** Where to cut `text` within its first `max` characters: after a paragraph, else a line, else a word,
 *  unless that leaves too little of it; never inside a character. */
export function findTextBreak(text: string, max: number): number {
  const least = Math.floor(max * 0.4)
  const natural = ['\n\n', '\n', ' ']
    .map((separator) => text.lastIndexOf(separator, max))
    .find((at) => at >= least && at > 0)
  const cut = natural ?? max
  return cut > 1 && /[\uD800-\uDBFF]/.test(text[cut - 1]!) ? cut - 1 : cut
}
