import { useCallback, useEffect, useState } from 'react'
import { z } from 'zod'

const EmulatorFrameChoiceSchema = z.enum(['match', 'ios', 'android', 'none'])
/** `match` draws the frame of the device's own platform. */
export type EmulatorFrameChoice = z.infer<typeof EmulatorFrameChoiceSchema>

const StoredFramesSchema = z.object({
  last: EmulatorFrameChoiceSchema,
  /** Oldest first; a closed tab's entry ages out. */
  tabs: z.array(z.tuple([z.string(), EmulatorFrameChoiceSchema]))
})
type StoredFrames = z.infer<typeof StoredFramesSchema>

const STORAGE_KEY = 'orca.emulator.frames'
const MAX_TABS = 200

export function isEmulatorFrameChoice(value: unknown): value is EmulatorFrameChoice {
  return EmulatorFrameChoiceSchema.safeParse(value).success
}

function readFrames(): StoredFrames {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const parsed = raw ? StoredFramesSchema.safeParse(JSON.parse(raw)) : null
    if (parsed?.success) {
      return parsed.data
    }
  } catch {
    // Storage is unavailable or damaged: start from the default.
  }
  return { last: 'match', tabs: [] }
}

function storePaneFrame(tabId: string, choice: EmulatorFrameChoice, last: EmulatorFrameChoice) {
  const tabs = readFrames().tabs.filter(([id]) => id !== tabId)
  tabs.push([tabId, choice])
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ last, tabs: tabs.slice(-MAX_TABS) }))
  } catch {
    // The choice still applies to this pane until it closes.
  }
}

/** Each pane keeps its own frame; a new pane starts with the one chosen last. */
export function useEmulatorFrameChoice(tabId: string | undefined) {
  const [choice, setChoice] = useState<EmulatorFrameChoice>(() => {
    const { last, tabs } = readFrames()
    return tabs.find(([id]) => id === tabId)?.[1] ?? last
  })
  // Pinned on open, so a later choice in another pane can't change this one after a restart.
  useEffect(() => {
    const { last, tabs } = readFrames()
    if (tabId && !tabs.some(([id]) => id === tabId)) {
      storePaneFrame(tabId, choice, last)
    }
  }, [choice, tabId])
  const choose = useCallback(
    (next: EmulatorFrameChoice) => {
      setChoice(next)
      if (tabId) {
        storePaneFrame(tabId, next, next)
      }
    },
    [tabId]
  )
  return [choice, choose] as const
}
