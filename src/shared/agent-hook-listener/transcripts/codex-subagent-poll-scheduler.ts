/** Share one deadline timer while keeping each pane’s deadline/payload/cancellation independent. */
// Use elapsed monotonic time so wall-clock corrections cannot stretch poll deadlines.
const monotonicNow = (): number => performance.now()

type SchedulerEntry<T> = { value: T; dueAt: number; seq: number }
type HeapNode<T> = { key: string; entry: SchedulerEntry<T> }

export class CodexSubagentPollScheduler<T> {
  private readonly entries = new Map<string, SchedulerEntry<T>>()
  private heap: HeapNode<T>[] = []
  private timer: ReturnType<typeof setTimeout> | undefined
  private timerDueAt: number | undefined
  private timerGeneration = 0
  private seq = 0
  private flushing = false

  constructor(
    private readonly delayMs: number,
    private readonly onDue: (key: string, value: T) => void,
    private readonly now: () => number = monotonicNow
  ) {}

  has(key: string): boolean {
    return this.entries.has(key)
  }

  schedule(key: string, value: T, delayMs = this.delayMs): void {
    const entry: SchedulerEntry<T> = {
      value,
      dueAt: this.now() + Math.max(0, delayMs),
      seq: ++this.seq
    }
    this.entries.set(key, entry)
    this.heapPush({ key, entry })
    this.maybeCompactHeap()
    if (!this.flushing) {
      this.arm()
    }
  }

  clear(key: string): void {
    if (!this.entries.delete(key)) {
      return
    }
    if (this.entries.size === 0) {
      this.heap = []
      this.cancelTimer()
      return
    }
    this.maybeCompactHeap()
  }

  clearAll(): void {
    this.entries.clear()
    this.heap = []
    this.cancelTimer()
  }

  get size(): number {
    return this.entries.size
  }

  private arm(): void {
    const next = this.peekLive()
    if (!next) {
      this.cancelTimer()
      return
    }
    const nextDueAt = next.entry.dueAt
    if (this.timer !== undefined && this.timerDueAt === nextDueAt) {
      return
    }
    if (this.timer !== undefined) {
      this.cancelTimer()
    }
    const generation = ++this.timerGeneration
    this.timerDueAt = nextDueAt
    const timer = setTimeout(
      () => {
        // Queued callbacks from replaced timers must not consume the active timer’s metadata or entries.
        if (this.timerGeneration !== generation || this.timer !== timer) {
          return
        }
        this.timer = undefined
        this.timerDueAt = undefined
        this.flush()
      },
      Math.max(0, nextDueAt - this.now())
    )
    this.timer = timer
    if (typeof timer.unref === 'function') {
      timer.unref()
    }
  }

  private cancelTimer(): void {
    const timer = this.timer
    this.timer = undefined
    this.timerDueAt = undefined
    this.timerGeneration += 1
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }

  private flush(): void {
    const now = this.now()
    const maxSeq = this.seq
    this.flushing = true
    try {
      // Pop one live entry per callback so earlier callbacks can cancel/replace unfired siblings and throws keep them.
      while (true) {
        const top = this.peekLive()
        if (!top || top.entry.dueAt > now || top.entry.seq > maxSeq) {
          break
        }
        this.heapPop()
        this.entries.delete(top.key)
        this.onDue(top.key, top.entry.value)
      }
    } finally {
      this.flushing = false
      this.maybeCompactHeap()
      this.arm()
    }
  }

  private before(a: HeapNode<T>, b: HeapNode<T>): boolean {
    return a.entry.dueAt !== b.entry.dueAt
      ? a.entry.dueAt < b.entry.dueAt
      : a.entry.seq < b.entry.seq
  }

  private peekLive(): HeapNode<T> | undefined {
    while (this.heap.length > 0) {
      const top = this.heap[0]
      if (this.entries.get(top.key) === top.entry) {
        return top
      }
      this.heapPop()
    }
    return undefined
  }

  private heapPush(node: HeapNode<T>): void {
    this.heap.push(node)
    let i = this.heap.length - 1
    while (i > 0) {
      const p = (i - 1) >> 1
      if (!this.before(this.heap[i], this.heap[p])) {
        break
      }
      ;[this.heap[i], this.heap[p]] = [this.heap[p], this.heap[i]]
      i = p
    }
  }

  private heapPop(): void {
    const last = this.heap.pop()
    if (this.heap.length === 0 || !last) {
      return
    }
    this.heap[0] = last
    this.siftDown(0)
  }

  private siftDown(i: number): void {
    const len = this.heap.length
    while (true) {
      const l = (i << 1) + 1
      const r = l + 1
      let min = i
      if (l < len && this.before(this.heap[l], this.heap[min])) {
        min = l
      }
      if (r < len && this.before(this.heap[r], this.heap[min])) {
        min = r
      }
      if (min === i) {
        break
      }
      ;[this.heap[i], this.heap[min]] = [this.heap[min], this.heap[i]]
      i = min
    }
  }

  private maybeCompactHeap(): void {
    if (this.heap.length <= this.entries.size * 4 + 64) {
      return
    }
    this.heap = this.heap.filter((node) => this.entries.get(node.key) === node.entry)
    for (let i = (this.heap.length >> 1) - 1; i >= 0; i -= 1) {
      this.siftDown(i)
    }
  }
}
