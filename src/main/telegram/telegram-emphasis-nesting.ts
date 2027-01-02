/** Makes overlapping b, i and s tags nest: Telegram refuses a whole message where they overlap. */
export function nestEmphasisTags(html: string): string {
  const open: string[] = []
  const nested = html.replace(/<(\/?)([bis])>/g, (tag, slash: string, name: string) => {
    if (!slash) {
      open.push(name)
      return tag
    }
    const inner = open.splice(open.lastIndexOf(name)).slice(1)
    open.push(...inner)
    const close = inner.toReversed().map((other) => `</${other}>`)
    return [...close, tag, ...inner.map((other) => `<${other}>`)].join('')
  })
  // Why: two that end together, as in `**bold *both***`, leave an empty `<i></i>` behind.
  return nested.replace(/<([bis])><\/\1>/g, '')
}
