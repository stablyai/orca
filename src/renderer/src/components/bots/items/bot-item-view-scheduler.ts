// Notice throttle (500ms min gap) and hidden-tab deferral for an open bot item view,
// while preserving immediate reads for mount, retry, assignee move, and rereadBotItemView.
import { onBotDocumentVisibilityChange } from '../bot-visibility-listener'

const ITEM_VIEW_MIN_READ_GAP_MS = 500

export type BotItemViewScheduler = {
  schedule: (immediate: boolean) => void
  isAgainQueued: () => boolean
  dispose: () => void
}

export function createBotItemViewScheduler(runRead: () => Promise<void>): BotItemViewScheduler {
  let live = true
  let running = false
  let again = false
  let againImmediate = false
  let missedWhileHidden = false
  let lastStartedAt = 0
  let timer: ReturnType<typeof setTimeout> | null = null

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const execute = async (): Promise<void> => {
    if (!live || running) {
      return
    }
    running = true
    missedWhileHidden = false
    lastStartedAt = Date.now()
    await runRead()
    running = false
    if (again && live) {
      const immediate = againImmediate
      again = false
      againImmediate = false
      schedule(immediate)
    }
  }

  const schedule = (immediate: boolean): void => {
    if (!live) {
      return
    }
    if (!immediate && document.visibilityState !== 'visible') {
      missedWhileHidden = true
      return
    }
    if (running) {
      again = true
      againImmediate ||= immediate
      return
    }
    if (immediate) {
      clearTimer()
      void execute()
      return
    }
    const wait = lastStartedAt + ITEM_VIEW_MIN_READ_GAP_MS - Date.now()
    if (wait > 0) {
      if (timer === null) {
        timer = setTimeout(() => {
          timer = null
          if (!live) {
            return
          }
          if (document.visibilityState !== 'visible') {
            missedWhileHidden = true
          } else {
            void execute()
          }
        }, wait)
      }
      return
    }
    clearTimer()
    void execute()
  }

  const stopVisibility = onBotDocumentVisibilityChange(() => {
    if (missedWhileHidden && document.visibilityState === 'visible') {
      missedWhileHidden = false
      schedule(true)
    }
  })

  return {
    schedule,
    isAgainQueued: () => again,
    dispose: () => {
      live = false
      clearTimer()
      stopVisibility()
    }
  }
}
