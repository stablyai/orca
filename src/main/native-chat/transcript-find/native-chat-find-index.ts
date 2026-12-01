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
const compare = (left: Document, right: Document): number =>
  left.sequence - right.sequence || left.sequenceIndex - right.sequenceIndex

/** A Fenwick tree keeps both occurrence and message ranks current when a live row changes. */
class FindRanks {
  private readonly tree: Weight[] = [{ matches: 0, entries: 0 }]

  private prefix(end: number, field: keyof Weight): number {
    let total = 0
    for (let i = end; i > 0; i -= i & -i) {
      total += this.tree[i]![field]
    }
    return total
  }

  before = (index: number): Weight => ({
    matches: this.prefix(index, 'matches'),
    entries: this.prefix(index, 'entries')
  })

  total = (): Weight => this.before(this.tree.length - 1)

  append(count: number): void {
    const index = this.tree.length
    const before = index - (index & -index)
    this.tree.push({
      matches: count + this.prefix(index - 1, 'matches') - this.prefix(before, 'matches'),
      entries:
        Number(count > 0) + this.prefix(index - 1, 'entries') - this.prefix(before, 'entries')
    })
  }

  update(row: number, previous: number, count: number): void {
    if (count === previous) {
      return
    }
    for (let i = row + 1; i < this.tree.length; i += i & -i) {
      this.tree[i]!.matches += count - previous
      this.tree[i]!.entries += Number(count > 0) - Number(previous > 0)
    }
  }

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

/** Stores only match-bearing messages (`count > 0`) so zero-match history never consumes memory. */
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
    for (const row of rows.filter((entry) => entry.count > 0).toSorted(compare)) {
      this.append(row)
    }
  }

  get retainedBytes(): number {
    return this.bytes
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
      const raw = updates.get(id)
      const next = raw && raw.count > 0 ? raw : undefined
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

  private firstRowAtOrAfterSequence(sequence: number, entries: number): number | undefined {
    let low = 0
    let high = entries
    while (low < high) {
      const mid = (low + high) >>> 1
      if (this.rows[this.ranks.rowAt(mid, 'entries')]!.sequence < sequence) {
        low = mid + 1
      } else {
        high = mid
      }
    }
    return low < entries ? this.ranks.rowAt(low, 'entries') : undefined
  }

  select(input: NativeChatFindInput): NativeChatFindResult {
    const { matches: totalMatches, entries } = this.ranks.total()
    if (!totalMatches) {
      return { totalMatches, activeIndex: -1, navigation: [], match: null }
    }
    const exactRow = input.start === undefined ? undefined : this.byId.get(input.start.entryId)
    const positionedRow =
      exactRow ??
      (input.start?.sequence !== undefined
        ? this.firstRowAtOrAfterSequence(input.start.sequence, entries)
        : undefined)
    const document = exactRow === undefined ? undefined : this.rows[exactRow]
    const wrap = (rank: number, total: number): number => ((rank % total) + total) % total
    const base = positionedRow === undefined ? 0 : this.ranks.before(positionedRow).matches
    const occurrence = document ? Math.min(input.start?.occurrence ?? 0, document.count) : 0
    const activeIndex =
      input.index === undefined
        ? wrap(base + occurrence + (input.offset ?? 0), totalMatches)
        : Math.min(input.index, totalMatches - 1)
    const activeRow = this.ranks.rowAt(activeIndex, 'matches')
    const before = this.ranks.before(activeRow)
    const first = entries <= WINDOW ? 0 : wrap(before.entries - (WINDOW >> 1), entries)
    const navigation = Array.from({ length: Math.min(WINDOW, entries) }, (_, index) => {
      const rowIndex = this.ranks.rowAt(wrap(first + index, entries), 'entries')
      const { entryId, count, sequence } = this.rows[rowIndex]!
      return { entryId, count, startIndex: this.ranks.before(rowIndex).matches, sequence }
    })
    const active = this.rows[activeRow]!
    return {
      totalMatches,
      activeIndex,
      navigation,
      match: {
        entryId: active.entryId,
        occurrence: activeIndex - before.matches,
        sequence: active.sequence
      }
    }
  }
}
