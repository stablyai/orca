// React keys for program lists that carry no ids: each entry keyed by its content, repeats numbered.

export function tspWithContentKeys<T>(
  items: readonly T[],
  contentOf: (item: T) => string
): { item: T; key: string }[] {
  const seen = new Map<string, number>()
  return items.map((item) => {
    const content = contentOf(item)
    const count = seen.get(content) ?? 0
    seen.set(content, count + 1)
    // The count's digits end at the first `:`, so distinct pairs never share a key.
    return { item, key: `${count}:${content}` }
  })
}
