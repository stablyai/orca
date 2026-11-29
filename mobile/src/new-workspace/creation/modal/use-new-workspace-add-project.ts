import { useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { ExecutionHostId } from '../../../../../src/shared/execution-host/execution-host'
import { useHostProfile } from '../../../host-catalog/use-host-profile'
import { useHostDisplay } from '../../../host-descriptors/use-host-display'
import type { AddProjectWay } from '../../../project-admission/AddProjectChoices'
import { useAddProjectFlow } from '../../../project-admission/use-add-project-flow'
import { useProjectAdmissionHosts } from '../../../project-admission/use-project-admission-hosts'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { MobileWorkspaceRepo } from '../forms/new-worktree-modal-types'
import type { NewWorktreeDrawerView } from './use-new-worktree-drawer-navigation'
import { useKeptByKey } from '../../../hooks/use-kept-by-key'

const NO_CAPABILITIES: readonly string[] = []

/** New workspace's Add project: its sheets open over the form and land back on it with the project picked. */
export function useNewWorkspaceAddProject(args: {
  visible: boolean
  client: RpcClient | null
  hostId: string | undefined
  hostCapabilities: readonly string[] | undefined
  serverClients: ReadonlyMap<ExecutionHostId, RpcClient>
  hostLabelById: ReadonlyMap<ExecutionHostId, string>
  admitRepo: (repo: MobileWorkspaceRepo, executionHost?: ExecutionHostId) => unknown
  drawerView: NewWorktreeDrawerView
  transitionDrawer: (view: Exclude<NewWorktreeDrawerView, 'transition'>) => void
}) {
  const queryClient = useQueryClient()
  const label = useHostDisplay(useHostProfile(args.hostId ?? '')).title
  // Servers are asked whether they take projects only once Add project opens, not on every form.
  const [opened, setOpened] = useState(false)
  // The relay feed rebuilds its label map every poll; an equal one keeps the hosts as they are.
  // Hidden, the key stays put and keeps the last map: nothing reads the labels then.
  const labelsKey = useMemo(() => {
    if (!args.visible) {
      return ''
    }
    let key = ''
    for (const [id, name] of args.hostLabelById) {
      key += `${id}\t${name}\n`
    }
    return key
  }, [args.hostLabelById, args.visible])
  const serverLabels = useKeptByKey(labelsKey, args.hostLabelById)
  const hosts = useProjectAdmissionHosts({
    client: args.client,
    label,
    capabilities: args.hostCapabilities ?? NO_CAPABILITIES,
    serverClients: args.serverClients,
    serverLabels,
    active: args.visible && opened
  })
  // Back from the first sheet returns to where Add project was opened: the picker or the form.
  const origin = useRef<'project' | 'form'>('form')
  const { drawerView, transitionDrawer, admitRepo, hostId } = args
  const flow = useAddProjectFlow({
    hosts,
    onAdded: (repo, host, _tag, current) => {
      admitRepo(repo, host.executionHost)
      // The host list's projects; a relayed server's list has no change signal to reread it.
      if (hostId) {
        void queryClient.invalidateQueries({ queryKey: ['orca', hostId, 'repo.list'] })
      }
      if (current && drawerView === 'addProject') {
        transitionDrawer('form')
      }
    },
    onExit: () => transitionDrawer(origin.current)
  })
  function open(way: AddProjectWay | 'choose', from: 'project' | 'form'): void {
    origin.current = from
    setOpened(true)
    transitionDrawer('addProject')
    flow.open(way)
  }
  return { flow, available: hosts.length > 0, open }
}
