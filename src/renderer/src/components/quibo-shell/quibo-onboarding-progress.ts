import { useCallback, useRef, useState } from 'react'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'

export const QUIBO_ONBOARDING_STEPS = [
  'welcome',
  'claude',
  'organisation',
  'code',
  'tickets',
  'done'
] as const
export type QuiboOnboardingStep = (typeof QUIBO_ONBOARDING_STEPS)[number]

/** The organisation being set up. Saved by name, never with its address or token file. */
export type QuiboOnboardingOrg = { name: string; computerId: string }
export type QuiboOnboardingProgress = {
  step: QuiboOnboardingStep
  org: QuiboOnboardingOrg | null
}

const STORAGE_KEY = 'quibo.onboarding'

const SavedSchema = lazyZodSchema(() =>
  z.object({
    /** Closed once, so it no longer opens by itself. */
    seen: z.boolean(),
    progress: z
      .object({
        step: z.enum(QUIBO_ONBOARDING_STEPS),
        org: z.object({ name: z.string(), computerId: z.string() }).nullable()
      })
      .nullable()
  })
)
type Saved = z.infer<typeof SavedSchema>

function read(): Saved {
  try {
    return SavedSchema.parse(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? ''))
  } catch {
    return { seen: false, progress: null }
  }
}

export type QuiboOnboardingMemory = Saved & {
  setProgress: (progress: QuiboOnboardingProgress) => void
  /** Without `finished`, the next visit continues at the same step. */
  leave: (finished: boolean) => void
}

/** Where the setup was left on this device. */
export function useQuiboOnboardingMemory(): QuiboOnboardingMemory {
  const [saved, setSaved] = useState(read)
  const latest = useRef(saved)
  const update = useCallback((change: (previous: Saved) => Saved): void => {
    const next = change(latest.current)
    latest.current = next
    setSaved(next)
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    } catch {
      /* remembered until the next start */
    }
  }, [])
  return {
    ...saved,
    setProgress: useCallback(
      (progress) => update((previous) => ({ ...previous, progress })),
      [update]
    ),
    leave: useCallback(
      (finished) =>
        update(({ progress }) => ({ seen: true, progress: finished ? null : progress })),
      [update]
    )
  }
}
