import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import {
  foldBotMachine,
  type BotMachineGroups
} from '../../../../src/shared/bots/bot-machine-groups'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { saveBotMachineGroups } from '../../bots/bot-machine-groups-operations'
import { useHostClient } from '../../transport/connection/host-client-hooks'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import type { HomeBotMachineLayoutTarget } from './home-bot-machines'

type Saved = Awaited<ReturnType<typeof saveBotMachineGroups>>
type Save = (groups: BotMachineGroups, baseUpdatedAt: number) => Promise<Saved | null>

/** One computer that keeps the layout: holds its connection and offers a save through it. */
function LayoutWriter(props: {
  target: HomeBotMachineLayoutTarget
  saves: RefObject<Map<string, Save>>
}) {
  const { saves } = props
  const { key, pairedHostId, executionHost } = props.target
  const { client } = useHostClient(pairedHostId, { passive: true })
  useEffect(() => {
    if (!client) {
      return
    }
    const scoped =
      executionHost === LOCAL_EXECUTION_HOST_ID
        ? client
        : scopeRpcClientToExecutionHost(client, executionHost)
    const registry = saves.current
    registry.set(key, (groups, base) =>
      saveBotMachineGroups(scoped, groups, base).catch(() => null)
    )
    return () => {
      registry.delete(key)
    }
  }, [client, key, executionHost, saves])
  return null
}

/** A machine's fold from the phone: shown at once, saved to this person's layout on every computer
 *  that keeps it, so the desktop shows it too. A computer holding a newer layout answers with it,
 *  and that one shows instead. With no computer keeping a layout the fold stays on this phone. */
export function useHomeBotMachineFolds(targets: readonly HomeBotMachineLayoutTarget[]): {
  unsaved: BotMachineGroups | null
  toggle: (groups: BotMachineGroups, machineId: string, folded: boolean) => void
  writers: ReactNode
} {
  const [unsaved, setUnsaved] = useState<BotMachineGroups | null>(null)
  const saves = useRef(new Map<string, Save>())
  // A computer's copy caught up with the edit (or passed it): its copy is the one to show.
  if (unsaved && targets.some((target) => target.baseUpdatedAt >= unsaved.updatedAt)) {
    setUnsaved(null)
  }
  const toggle = (groups: BotMachineGroups, machineId: string, folded: boolean): void => {
    const next = foldBotMachine(groups, machineId, folded, Date.now())
    if (next === groups) {
      return
    }
    setUnsaved(next)
    if (!targets.length) {
      return
    }
    void Promise.all(
      targets.map((target) => saves.current.get(target.key)?.(next, target.baseUpdatedAt) ?? null)
    ).then((answers) => {
      const newer = answers.find((answer) => answer && !answer.saved)
      if (newer) {
        setUnsaved(newer.groups)
      } else if (!answers.some((answer) => answer?.saved)) {
        setUnsaved((current) => (current === next ? null : current))
      }
    })
  }
  return {
    unsaved,
    toggle,
    writers: targets.map((target) => (
      <LayoutWriter key={target.key} target={target} saves={saves} />
    ))
  }
}
