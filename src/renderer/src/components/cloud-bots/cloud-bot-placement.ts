// Orca Cloud as New bot's placement (DESIGN 4.5): its own choice in the Computer list, not a host,
// so cloud sandboxes never become bot hosts (#931) and a cloud bot never runs on a computer of yours.
import { useState } from 'react'
import { ORCA_CLOUD_LABEL } from '@/components/new-workspace/run-target/run-target-options'
import type { EphemeralVmRecipeOption } from '@/components/new-workspace/run-target/run-target-options'
import { useCloudBotsAccess } from './use-cloud-bots-access'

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
}

/** `initiallySelected`: New bot from a cloud bot's copy starts on Orca Cloud. */
export function useCloudBotPlacement(initiallySelected = false): CloudBotPlacement {
  const offered = useCloudBotsAccess() === 'create'
  const [selected, setSelected] = useState(initiallySelected)
  return { offered, selected: offered && selected, setSelected }
}
