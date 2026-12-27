import { useRef, useState } from 'react'
import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'

// Only a confirmed conflict can establish a new baseline for an explicit retry.
export class AgentLaunchArgumentsChanged extends Error {
  constructor(readonly latest: string) {
    super('agent_launch_arguments_changed')
  }
}

export function useAgentLaunchFieldWrite(): {
  pending: boolean
  /** Resolves once no write is left, including any started meanwhile. */
  settled: () => Promise<void>
  write: (value: string, save: () => void | Promise<void>, onSaved?: () => void) => void
} {
  const tail = useRef<Promise<void> | null>(null)
  const queuedValues = useRef(new Set<string>())
  const [pending, setPending] = useState(false)
  const write = (value: string, save: () => void | Promise<void>, onSaved?: () => void): void => {
    if (queuedValues.current.has(value)) {
      return
    }
    const result = tail.current ? tail.current.then(save) : save()
    if (!result) {
      onSaved?.()
      return
    }
    queuedValues.current.add(value)
    setPending(true)
    const completion: Promise<void> = result
      .then(() => {
        if (tail.current === completion) {
          onSaved?.()
        }
      })
      .catch(() => {})
      .finally(() => {
        queuedValues.current.delete(value)
        if (tail.current === completion) {
          tail.current = null
          setPending(false)
        }
      })
    tail.current = completion
  }
  const settled = async (): Promise<void> => {
    while (tail.current) {
      await tail.current
    }
  }
  return { pending, settled, write }
}

/** Runs the save a blur would have made when the window closes on a focused field. */
export function useSaveLaunchFieldBeforeWindowClose(
  draft: string | null,
  commit: () => void,
  settled: () => Promise<void>
): void {
  useSaveBeforeWindowClose(draft, async () => {
    commit()
    await settled()
  })
}
