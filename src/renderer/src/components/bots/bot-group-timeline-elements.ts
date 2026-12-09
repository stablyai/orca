type Row = { key: string; element: HTMLDivElement }

export function createBotGroupTimelineElements() {
  const byKey = new Map<string, Row>()
  const byElement = new WeakMap<Element, Row>()
  return {
    attach(key: string, element: HTMLDivElement) {
      const previous = byElement.get(element)
      if (previous && byKey.get(previous.key) === previous) {
        byKey.delete(previous.key)
      }
      const row = { key, element }
      byKey.set(key, row)
      byElement.set(element, row)
      return () => {
        if (byKey.get(key) === row) {
          byKey.delete(key)
        }
        if (byElement.get(element) === row) {
          byElement.delete(element)
        }
      }
    },
    element: (key: string) => byKey.get(key)?.element,
    key(node: Node | null) {
      for (
        let el = node instanceof Element ? node : node?.parentElement;
        el;
        el = el.parentElement
      ) {
        const row = byElement.get(el)
        if (row && byKey.get(row.key) === row) {
          return row.key
        }
      }
      return undefined
    },
    in(column: HTMLElement): Row[] {
      const rows: Row[] = []
      // The measured order is the current DOM order, not the lifetime of individual refs.
      for (const element of column.children) {
        const row = byElement.get(element)
        if (row && byKey.get(row.key) === row) {
          rows.push(row)
        }
      }
      return rows
    }
  }
}

export type BotGroupTimelineElements = ReturnType<typeof createBotGroupTimelineElements>
