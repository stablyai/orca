const MAX_QUERIES = 256
const MAX_AGE_MS = 10_000

/* oxlint-disable no-control-regex -- terminal control sequences */
const ANSWERS: [query: RegExp, reply: RegExp][] = [
  [/^\x1b\[0*(?:[;:][\d;:]*)?c$/, /^\x1b\[\?[\d;]*c$/],
  [/^\x1b\[>0*(?:[;:][\d;:]*)?c$/, /^\x1b\[>[\d;]*c$/],
  [/^\x1b\[0*5(?:[;:][\d;:]*)?n$/, /^\x1b\[0n$/],
  [/^\x1b\[0*6(?:[;:][\d;:]*)?n$/, /^\x1b\[\d+;\d+R$/],
  [/^\x1b\[\?0*6(?:[;:][\d;:]*)?n$/, /^\x1b\[\?\d+;\d+R$/],
  [/^\x1b\[0*14(?:[;:][\d;:]*)?t$/, /^\x1b\[4;\d+;\d+t$/],
  [/^\x1b\[0*16(?:[;:][\d;:]*)?t$/, /^\x1b\[6;\d+;\d+t$/],
  [/^\x1b\[0*18(?:[;:][\d;:]*)?t$/, /^\x1b\[8;\d+;\d+t$/],
  [/^\x1b\[\?[\d;:]*u$/, /^\x1b\[\?\d+u$/],
  [/^\x1b\[>0*(?:[;:][\d;:]*)?q$/, /^\x1bP>\|[^\x1b]*\x1b\\$/],
  [/^\x1b\[(\??)0*(\d+)(?:[;:][\d;:]*)?\$p$/, /^\x1b\[(\??)(\d+);\d\$y$/],
  [/^\x1bP\$q/, /^\x1bP[01]\$r[^\x1b]*\x1b\\$/],
  [/^\x1b\]0*(1[012]);\?(?:\x07|\x1b\\|\x9c)$/, /^\x1b\](1[012]);rgb:[\da-f/]+(?:\x07|\x1b\\)$/i]
]
/** Older viewers don't mark their replies, and there modified F3 looks like the cursor in the first row. */
const MAY_BE_MODIFIED_F3 = /^\x1b\[1;\d+R$/
/** Several colors in one query: more answers than can be counted here. */
const COLOR_QUERY = /^(?:\x1b\]|\x9d)0*1[012];/
/* oxlint-enable no-control-regex */

type SharedQuery = { seq: number; kind: string; at: number; answeredBy: object[] }

function kindOf(text: string, side: 0 | 1): string | null {
  const sevenBit = text.replace(
    /^[\x90\x9b\x9d]/,
    (c1) => `\x1b${String.fromCharCode(c1.charCodeAt(0) - 0x40)}`
  )
  for (const [index, answer] of ANSWERS.entries()) {
    const match = answer[side].exec(sevenBit)
    if (match) {
      return [index, ...match.slice(1)].join(' ')
    }
  }
  return null
}

/** The queries that several remote views get. The first answer counts: another one reaches the program as typed text. */
export class SharedQueryAnswers {
  /** Until the note is too old, the shell exits, or fewer than two views are left. */
  private readonly terminals = new Map<string, { numbering: number; queries: SharedQuery[] }>()

  forget(ptyId: string): void {
    this.terminals.delete(ptyId)
  }

  isCounting(ptyId: string): boolean {
    return this.terminals.has(ptyId)
  }

  note(ptyId: string, numbering: number, queries: readonly { seq: number; data: string }[]): void {
    const known = this.current(ptyId, numbering)
    const lastSeq = known.at(-1)?.seq ?? -1
    const at = Date.now()
    for (const { seq, data } of queries) {
      const kind = kindOf(data, 0)
      // A view that joined halfway through a query did not note it, but can have noted later ones.
      if (kind !== null && !known.some((query) => query.seq === seq && query.kind === kind)) {
        known.push({ seq, kind, at, answeredBy: [] })
      } else if (seq > lastSeq && COLOR_QUERY.test(data)) {
        known.length = 0
      }
    }
    known.sort((a, b) => a.seq - b.seq)
    if (known.length > 0) {
      this.terminals.set(ptyId, { numbering, queries: known.slice(-MAX_QUERIES) })
    } else {
      this.forget(ptyId)
    }
  }

  /** Takes a view's reply as the answer to one of the queries; null when none of them can be meant. */
  answer(
    ptyId: string,
    numbering: number,
    view: object,
    reply: string,
    isMarkedReply: boolean
  ): { isRepeated: boolean; undo: () => void } | null {
    if (!this.terminals.has(ptyId) || (!isMarkedReply && MAY_BE_MODIFIED_F3.test(reply))) {
      return null
    }
    const kind = kindOf(reply, 1)
    const queries = this.current(ptyId, numbering).filter((query) => query.kind === kind)
    const open = queries.find(({ answeredBy }) => answeredBy.length === 0)
    const query = open ?? queries.find(({ answeredBy }) => !answeredBy.includes(view))
    if (!query) {
      return null
    }
    query.answeredBy.push(view)
    return {
      isRepeated: query !== open && isMarkedReply,
      undo: () => query.answeredBy.splice(query.answeredBy.indexOf(view), 1)
    }
  }

  private current(ptyId: string, numbering: number): SharedQuery[] {
    const known = this.terminals.get(ptyId)
    const cutoff = Date.now() - MAX_AGE_MS
    return known?.numbering === numbering ? known.queries.filter(({ at }) => at >= cutoff) : []
  }
}
