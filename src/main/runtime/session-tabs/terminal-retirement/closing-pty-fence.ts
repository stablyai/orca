import type { PtyIncarnationId } from '#shared/terminal/pty/lifecycle/pty-incarnation'
import { isSuccessor, type OwedPtyIncarnations } from './explicit-terminal-close-pty-stops'

/** The terminals closes take out of the layout, until their stop settles: placement must not show them again. */
export class ClosingPtyFence {
  private readonly closes = new Set<OwedPtyIncarnations>()

  async hold<T>(owed: OwedPtyIncarnations, close: () => Promise<T>): Promise<T> {
    this.closes.add(owed)
    try {
      return await close()
    } finally {
      this.closes.delete(owed)
    }
  }

  isClosing(ptyId: string, incarnationId: PtyIncarnationId | null | undefined): boolean {
    return [...this.closes].some(
      (owed) => owed.has(ptyId) && !isSuccessor(owed.get(ptyId), incarnationId)
    )
  }
}
