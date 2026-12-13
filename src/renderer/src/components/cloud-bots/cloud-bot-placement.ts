// Orca Cloud as New bot's placement (DESIGN 4.5): its own choice in the Computer list, not a host,
// so cloud sandboxes never become bot hosts (#931) and a cloud bot never runs on a computer of yours.
import { useCallback, useRef, useState } from 'react'
import { ORCA_CLOUD_LABEL } from '@/components/new-workspace/run-target/run-target-options'
import type { EphemeralVmRecipeOption } from '@/components/new-workspace/run-target/run-target-options'
import { useAppStore } from '@/store'
import { useCloudBotsAccess, useCloudBotsOfferGap } from './use-cloud-bots-access'

/**
 * The Computer list's Orca Cloud row, as the run-target list draws it. A label only: nothing runs
 * its lifecycle strings, and it never reaches the workspace recipe paths.
 */
export const CLOUD_BOT_PLACEMENT_ROW: EphemeralVmRecipeOption = {
  id: 'cloud-bot',
  name: ORCA_CLOUD_LABEL,
  create: '',
  provider: 'orca-cloud'
}

export type CloudBotPlacement = {
  /** The account may create cloud bots (`cloud.bots`). */
  offered: boolean
  selected: boolean
  setSelected: (selected: boolean) => void
  /** Why Orca Cloud can't run the bot's project (multi-repo, for now); the row says so and can't be picked. */
  unavailableReason?: string | null
  /**
   * Signed out: the row is Run on's sign-in row, and this starts sign-in. Orca Cloud is picked once
   * the account turns out to have `cloud.bots`.
   */
  signIn?: () => void
  /** Signed in without `cloud.bots`: the row is shown disabled, saying cloud bots aren't on. */
  notOn?: boolean
}

export function useCloudBotPlacement(): CloudBotPlacement {
  const offered = useCloudBotsAccess() === 'create'
  const gap = useCloudBotsOfferGap()
  const [selected, setSelectedState] = useState(false)
  // Any pick (a computer, Orca Cloud) or the dialog's reset since sign-in started outranks the
  // pick that sign-in makes when it finishes, so a sign-in finished late never moves the field.
  const picks = useRef(0)
  const setSelected = useCallback((next: boolean): void => {
    picks.current += 1
    setSelectedState(next)
  }, [])
  const signIn = useCallback((): void => {
    const pick = ++picks.current
    void useAppStore
      .getState()
      .connectCurrentOrcaProfile()
      .then((result) => {
        if (result?.status === 'connected' && pick === picks.current) {
          setSelectedState(true)
        }
      })
  }, [])
  return {
    offered,
    selected: offered && selected,
    setSelected,
    ...(!offered && gap === 'sign-in' ? { signIn } : {}),
    ...(!offered && gap === 'not-on' ? { notOn: true } : {})
  }
}
