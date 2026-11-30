import type {
  NativeChatFindDocument,
  NativeChatFindInput,
  NativeChatFindResult
} from '../../../shared/native-chat/find/native-chat-session-find'

export type OrderedFindDocument = NativeChatFindDocument & {
  sequence: number
  sequenceIndex: number
}
type Document = OrderedFindDocument
type Weight = { matches: number; entries: number }
const WINDOW = 17

function compare(left: Document, right: Document): number {
  return left.sequence - right.sequence || left.sequenceIndex - right.sequenceIndex
}

/** A Fenwick tree keeps both occurrence and message ranks current when a live row changes. */
class FindRanks {
  private readonly tree: Weight[] = [{ matches: 0, entries: 0 }]

  private prefix(end: number, field: keyof Weight): number {
    let total = 0
    for (let index = end; index > 0; index -= index & -index) {
      total += this.tree[index]![field]
    }
    return total
  }

  before(index: number): Weight {
    return { matches: this.prefix(index, 'matches'), entries: this.prefix(index, 'entries') }
  }

  total(): Weight {
    return this.before(this.tree.length - 1)
  }

  append(count: number): void {
    const index = this.tree.length
    const through = index - 1
    const before = index - (index & -index)
    this.tree.push({
      matches: count + this.prefix(through, 'matches') - this.prefix(before, 'matches'),
      entries: Number(count > 0) + this.prefix(through, 'entries') - this.prefix(before, 'entries')
    })
  }

  update(row: number, previous: number, count: number): void {
    if (count === previous) {
      return
    }
    for (let index = row + 1; index < this.tree.length; index += index & -index) {
      this.tree[index]!.matches += count - previous
      this.tree[index]!.entries += Number(count > 0) - Number(previous > 0)
    }
  }

  /** Row containing a zero-based occurrence or match-bearing message rank. */
  rowAt(rank: number, field: keyof Weight): number {
    let row = 0
    for (let bit = 2 ** Math.floor(Math.log2(this.tree.length)); bit > 0; bit >>= 1) {
      const next = row + bit
      if (next < this.tree.length && this.tree[next]![field] <= rank) {
        rank -= this.tree[next]![field]
        row = next
      }
    }
    return row
  }
}

export class NativeChatFindIndex {
  private rows: (Document | undefined)[] = []
  private byId = new Map<string, number>()
  private ranks = new FindRanks()
  private bytes = 0
  private removed = 0
  private tail: Document | undefined

  constructor(
    rows: readonly Document[],
    private readonly limit = 32 * 1024 * 1024
  ) {
    for (const row of rows.toSorted(compare)) {
      this.append(row)
    }
  }

  get retainedBytes(): number {
    return this.bytes
  }

  resolveId(predicate: (id: string) => boolean): string | undefined {
    let match: string | undefined
    for (const id of this.byId.keys()) {
      if (predicate(id)) {
        if (match !== undefined) {
          return undefined
        }
        match = id
      }
    }
    return match
  }

  has(id: string): boolean {
    return this.byId.has(id)
  }

  private append(document: Document): void {
    this.bytes += 128 + 2 * document.entryId.length
    if (this.bytes > this.limit) {
      throw new Error('Chat find exceeds its read budget')
    }
    this.byId.set(document.entryId, this.rows.length)
    this.rows.push(document)
    this.tail = document
    this.ranks.append(document.count)
  }

  private rewrite(rows: Document[]): void {
    this.rows = []
    this.byId.clear()
    this.ranks = new FindRanks()
    this.bytes = 0
    this.removed = 0
    this.tail = undefined
    for (const row of rows.sort(compare)) {
      this.append(row)
    }
  }

  apply(changedIds: Set<string>, updates: Map<string, Document>): void {
    const appended: Document[] = []
    let needsOrdering = false
    for (const id of changedIds) {
      const index = this.byId.get(id)
      const next = updates.get(id)
      const current = index === undefined ? undefined : this.rows[index]
      if (current && next && compare(current, next) === 0) {
        this.rows[index!] = next
        this.ranks.update(index!, current.count, next.count)
        continue
      }
      if (current) {
        this.rows[index!] = undefined
        this.byId.delete(id)
        this.ranks.update(index!, current.count, 0)
        this.removed++
      }
      if (next) {
        appended.push(next)
        needsOrdering ||= this.tail !== undefined && compare(next, this.tail) < 0
      }
    }
    if (needsOrdering || this.removed > this.rows.length / 2) {
      this.rewrite([...this.rows.filter((row) => row !== undefined), ...appended])
      return
    }
    for (const row of appended.sort(compare)) {
      this.append(row)
    }
  }

  select(input: NativeChatFindInput): NativeChatFindResult {
    const { matches: totalMatches, entries } = this.ranks.total()
    const anchor = input.messageAnchor === undefined ? input.start?.entryId : input.messageAnchor
    const row = typeof anchor === 'string' ? this.byId.get(anchor) : undefined
    const document = row === undefined ? undefined : this.rows[row]
    if (!totalMatches || (input.messageAnchor !== undefined && !document?.count)) {
      return {
        totalMatches,
        activeIndex: -1,
        navigation: [],
        match: null,
        ...(document && input.messageAnchor !== undefined
          ? { anchorEntryId: document.entryId }
          : {})
      }
    }
    const wrap = (rank: number, total: number): number => ((rank % total) + total) % total
    const base = row === undefined ? 0 : this.ranks.before(row).matches
    const occurrence = Math.min(input.start?.occurrence ?? 0, document?.count ?? 0)
    const activeIndex =
      input.index === undefined
        ? wrap(base + occurrence + (input.offset ?? 0), totalMatches)
        : Math.min(input.index, totalMatches - 1)
    const activeRow = this.ranks.rowAt(activeIndex, 'matches')
    const before = this.ranks.before(activeRow)
    const first = entries <= WINDOW ? 0 : wrap(before.entries - (WINDOW >> 1), entries)
    const navigation = Array.from({ length: Math.min(WINDOW, entries) }, (_, index) => {
      const rowIndex = this.ranks.rowAt(wrap(first + index, entries), 'entries')
      const { entryId, count } = this.rows[rowIndex]!
      return { entryId, count, startIndex: this.ranks.before(rowIndex).matches }
    })
    return {
      totalMatches,
      activeIndex,
      navigation,
      match: { entryId: this.rows[activeRow]!.entryId, occurrence: activeIndex - before.matches }
    }
  }
}
