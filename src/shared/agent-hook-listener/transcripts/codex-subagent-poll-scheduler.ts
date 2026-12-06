/** Share one deadline timer while keeping each pane’s deadline/payload/cancellation independent. */
// Use elapsed monotonic time so wall-clock corrections cannot stretch poll deadlines.
const monotonicNow = (): number => performance.now()

type ScheduledEntry<T> = { value: T; dueAt: number; seq: number }
type HeapNode = { key: string; dueAt: number; seq: number }

function heapNodeBefore(a: HeapNode, b: HeapNode): boolean {
  return a.dueAt !== b.dueAt ? a.dueAt < b.dueAt : a.seq < b.seq
}

export class CodexSubagentPollScheduler<T> {
  private readonly entries = new Map<string, ScheduledEntry<T>>()
  private heap: HeapNode[] = []
  private nextSeq = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private timerDueAt: number | undefined
  private timerGeneration = 0
  private flushing = false

  constructor(
    private readonly delayMs: number,
    private readonly onDue: (key: string, value: T) => void,
    private readonly now: () => number = monotonicNow
  ) {}

  schedule(key: string, value: T, delayMs = this.delayMs): void {
    const previous = this.entries.get(key)
    const seq = ++this.nextSeq
    const dueAt = this.now() + delayMs
    this.entries.set(key, { value, dueAt, seq })
    this.heapPush({ key, dueAt, seq })
    this.compactHeapIfNeeded()
    if (
      !this.flushing &&
      (this.timer === undefined ||
        this.timerDueAt === undefined ||
        dueAt < this.timerDueAt ||
        (previous !== undefined && previous.dueAt <= this.timerDueAt))
    ) {
      this.arm()
    }
  }

  clear(key: string): void {
    const removed = this.entries.get(key)
    if (!removed) {
      return
    }
    this.entries.delete(key)
    if (this.entries.size === 0) {
      this.heap.length = 0
      this.cancelTimer()
      return
    }
    this.compactHeapIfNeeded()
    if (!this.flushing && (this.timerDueAt === undefined || removed.dueAt <= this.timerDueAt)) {
      this.arm()
    }
  }

  clearAll(): void {
    this.entries.clear()
    this.heap.length = 0
    this.cancelTimer()
  }

  has(key: string): boolean {
    return this.entries.has(key)
  }

  get size(): number {
    return this.entries.size
  }

  private arm(): void {
    const next = this.peekValidMin()
    if (!next) {
      this.cancelTimer()
      return
    }
    const nextDueAt = next.dueAt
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
    const dueItems: { key: string; seq: number }[] = []
    while (this.heap.length > 0 && this.heap[0].dueAt <= now) {
      const node = this.heapPop()!
      const current = this.entries.get(node.key)
      if (current && current.seq === node.seq) {
        dueItems.push({ key: node.key, seq: node.seq })
      }
    }
    this.flushing = true
    let nextIndex = 0
    try {
      // Re-read each entry before firing so a callback can cancel or reschedule unfired siblings like independent timers.
      for (; nextIndex < dueItems.length; nextIndex++) {
        const { key, seq } = dueItems[nextIndex]
        const entry = this.entries.get(key)
        if (!entry || entry.seq !== seq || entry.dueAt > now) {
          continue
        }
        this.entries.delete(key)
        this.onDue(key, entry.value)
      }
    } finally {
      for (let i = nextIndex; i < dueItems.length; i++) {
        const { key, seq } = dueItems[i]
        const entry = this.entries.get(key)
        if (entry && entry.seq === seq) {
          this.heapPush({ key, dueAt: entry.dueAt, seq })
        }
      }
      this.flushing = false
      this.compactHeapIfNeeded()
      this.arm()
    }
  }

  private peekValidMin(): HeapNode | undefined {
    while (this.heap.length > 0) {
      const top = this.heap[0]
      const current = this.entries.get(top.key)
      if (current && current.seq === top.seq) {
        return top
      }
      this.heapPop()
    }
    return undefined
  }

  private compactHeapIfNeeded(): void {
    if (this.heap.length <= 64 || this.heap.length <= this.entries.size * 4) {
      return
    }
    this.heap = []
    for (const [key, entry] of this.entries) {
      this.heapPush({ key, dueAt: entry.dueAt, seq: entry.seq })
    }
  }

  private heapPush(node: HeapNode): void {
    const heap = this.heap
    let index = heap.length
    heap.push(node)
    while (index > 0) {
      const parent = (index - 1) >> 1
      if (!heapNodeBefore(node, heap[parent])) {
        break
      }
      heap[index] = heap[parent]
      index = parent
    }
    heap[index] = node
  }

  private heapPop(): HeapNode | undefined {
    const heap = this.heap
    const top = heap[0]
    const last = heap.pop()
    if (heap.length > 0 && last) {
      let index = 0
      const length = heap.length
      while (true) {
        const left = index * 2 + 1
        if (left >= length) {
          break
        }
        const right = left + 1
        const smallest = right < length && heapNodeBefore(heap[right], heap[left]) ? right : left
        if (!heapNodeBefore(heap[smallest], last)) {
          break
        }
        heap[index] = heap[smallest]
        index = smallest
      }
      heap[index] = last
    }
    return top
  }
}
