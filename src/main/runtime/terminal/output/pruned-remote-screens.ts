import { BoundedMap } from '#shared/collections/bounded-map'
import type {
  RuntimeHeadlessTerminal,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'

type Owner = Pick<RuntimePtyWorktreeRecord, 'ptyId' | 'connectionId' | 'incarnationId'>
export type HeadlessExitHold = { count: number; exited: RuntimeHeadlessTerminal | null }
type SavedScreen = {
  hold: HeadlessExitHold | undefined
  connectionId: string | null
  incarnationId: Owner['incarnationId']
  model: RuntimeHeadlessTerminal
  received: number
  preferProvider: boolean
}

export function disposeHeadlessEmulator(state: RuntimeHeadlessTerminal): void {
  const dispose = (): void => {
    state.placeholderImages.dispose()
    state.emulator.dispose()
  }
  void state.writeChain.then(dispose, dispose)
}

function release({ model, hold }: SavedScreen): void {
  model.emulator.disableQueryReplyForwarding()
  model.ownership.dispose()
  if (hold && hold.count > 0 && !hold.exited) {
    hold.exited = model
  } else {
    disposeHeadlessEmulator(model)
  }
}

export class PrunedRemoteScreens {
  private readonly screens = new BoundedMap<string, SavedScreen>({
    maxEntries: 128,
    onEvict: release
  })

  constructor(
    private readonly live: Map<string, RuntimeHeadlessTerminal>,
    private readonly sequences: Map<string, number>,
    private readonly preferred: Set<string>,
    private readonly hydration: Map<string, 'pending' | 'done'>
  ) {}

  save({ ptyId, connectionId, incarnationId }: Owner, hold?: HeadlessExitHold): void {
    const model = this.live.get(ptyId)
    if (!model) {
      return
    }
    const preferProvider = this.preferred.has(ptyId) || this.hydration.get(ptyId) === 'pending'
    const received = this.sequences.get(ptyId) ?? 0
    this.live.delete(ptyId)
    this.hydration.delete(ptyId)
    this.forget(ptyId)
    this.screens.set(ptyId, { connectionId, incarnationId, model, received, preferProvider, hold })
  }

  heldFrame(ptyId: string, hold: HeadlessExitHold): RuntimeHeadlessTerminal | undefined {
    const saved = this.screens.peek(ptyId)
    return saved?.hold === hold ? saved.model : undefined
  }

  forget(ptyId: string): void {
    const saved = this.screens.peek(ptyId)
    if (saved) {
      saved.hold = undefined
      this.retire(ptyId)
    }
  }

  retire(ptyId: string): void {
    const saved = this.screens.peek(ptyId)
    if (saved) {
      this.screens.delete(ptyId)
      release(saved)
    }
  }

  restore({ ptyId, connectionId, incarnationId }: Owner): void {
    const saved = this.screens.peek(ptyId)
    if (!saved) {
      return
    }
    // A replacement stream or seed owns its own sequence and must not inherit history.
    if (saved.connectionId !== connectionId || this.live.has(ptyId) || this.sequences.has(ptyId)) {
      this.forget(ptyId)
      return
    }
    // Floating inventory can find the PTY before the relay identifies its process.
    if (saved.incarnationId && !incarnationId) {
      return
    }
    if (saved.incarnationId !== incarnationId) {
      this.forget(ptyId)
      return
    }
    this.screens.delete(ptyId)
    this.live.set(ptyId, saved.model)
    // Keep received and parsed progress independent. A reported output gap discards the saved model.
    this.sequences.set(ptyId, saved.received)
    if (saved.preferProvider) {
      this.preferred.add(ptyId)
    }
  }
}
