import { useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { ExecutionHostId } from '../../../../../src/shared/execution-host/execution-host'
import { useHostProfile } from '../../../host-catalog/use-host-profile'
import { useHostDisplay } from '../../../host-descriptors/use-host-display'
import type { AddProjectWay } from '../../../project-admission/AddProjectChoices'
import { useAddProjectFlow } from '../../../project-admission/use-add-project-flow'
import { useAddProjectBackClaim } from '../../../project-admission/use-add-project-back-claim'
import {
  useProjectAdmissionHosts,
  type ProjectAdmissionHost
} from '../../../project-admission/use-project-admission-hosts'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { MobileWorkspaceRepo } from '../forms/new-worktree-modal-types'
import { isAddProjectView, type NewWorktreeDrawerView } from './use-new-worktree-drawer-navigation'
import type { AddProjectPage } from '../../../project-admission/add-project-flow-types'
import { useKeptByKey } from '../../../hooks/use-kept-by-key'
import { MOBILE_PROJECTLESS_THREADS_RUNTIME_CAPABILITY } from '../../../../../src/shared/remote-runtime/protocol/mobile-runtime-capabilities'
import { useNewWorkspaceGroupPick, type NoProjectOffer } from './use-new-workspace-group-target'

const NO_CAPABILITIES: readonly string[] = []
const NO_SERVER_CLIENTS: ReadonlyMap<ExecutionHostId, RpcClient> = new Map()
const NO_HOST_LABELS: ReadonlyMap<ExecutionHostId, string> = new Map()

const ADD_PROJECT_VIEW_OF: Record<AddProjectPage, Exclude<NewWorktreeDrawerView, 'transition'>> = {
  choose: 'addChoose',
  folder: 'addFolder',
  clone: 'addClone',
  create: 'addCreate',
  cloneInto: 'addCloneInto',
  createIn: 'addCreateIn'
}

const ADD_PROJECT_PAGE_OF: Partial<Record<NewWorktreeDrawerView, AddProjectPage>> = {
  addChoose: 'choose',
  addFolder: 'folder',
  addClone: 'clone',
  addCreate: 'create',
  addCloneInto: 'cloneInto',
  addCreateIn: 'createIn'
}

/** New workspace's Add project: its views replace the form inside the one drawer and land back on it with the project picked. */
export function useNewWorkspaceAddProject(args: {
  groupChoice: Parameters<typeof useNewWorkspaceGroupPick>[0]['groupChoice']
  visible: boolean
  client: RpcClient | null
  hostId: string | undefined
  hostCapabilities: readonly string[] | undefined
  serverClients: ReadonlyMap<ExecutionHostId, RpcClient> | undefined
  hostLabelById: ReadonlyMap<ExecutionHostId, string> | undefined
  admitRepo: (repo: MobileWorkspaceRepo, executionHost?: ExecutionHostId) => unknown
  relist: (executionHost?: ExecutionHostId) => void
  /** Every listed repo, for the groups' project counts. */
  repos: readonly MobileWorkspaceRepo[]
  /** The form drawer's settled view (formContentView): during a transition, the one it is leaving. */
  drawerView: NewWorktreeDrawerView
  transitionDrawer: (view: Exclude<NewWorktreeDrawerView, 'transition'>) => void
}) {
  const queryClient = useQueryClient()
  const label = useHostDisplay(useHostProfile(args.hostId ?? '')).title
  // Servers are asked whether they take projects only once Add project opens, not on every form.
  const [opened, setOpened] = useState(false)
  // The relay feed rebuilds its label map every poll; an equal one keeps the hosts as they are.
  const hostLabels = args.hostLabelById ?? NO_HOST_LABELS
  // Hidden, the key stays put and keeps the last map: nothing reads the labels then.
  const labelsKey = useMemo(() => {
    if (!args.visible) {
      return ''
    }
    let key = ''
    for (const [id, name] of hostLabels) {
      key += `${id}	${name}
`
    }
    return key
  }, [hostLabels, args.visible])
  const serverLabels = useKeptByKey(labelsKey, hostLabels)
  const hosts = useProjectAdmissionHosts({
    client: args.client,
    label,
    capabilities: args.hostCapabilities ?? NO_CAPABILITIES,
    serverClients: args.serverClients ?? NO_SERVER_CLIENTS,
    serverLabels,
    active: args.visible && opened
  })
  // Back from the first sheet returns to where Add project was opened: the picker or the form.
  const origin = useRef<'project' | 'form'>('form')
  const { drawerView, transitionDrawer, admitRepo, relist, hostId } = args
  const flow = useAddProjectFlow({
    hosts,
    cloneScope: hostId ? `new-workspace:${hostId}` : undefined,
    onAdded: (repo, host, _tag, current) => {
      // A background clone must not replace the target picked after leaving Add project.
      if (current && isAddProjectView(drawerView)) {
        admitRepo(repo, host.executionHost)
        transitionDrawer('form')
      } else {
        relist(host.executionHost)
      }
      // The host list's projects; a relayed server's list has no change signal to reread it.
      if (hostId) {
        void queryClient.invalidateQueries({ queryKey: ['orca', hostId, 'repo.list'] })
      }
    },
    onExit: () => transitionDrawer(origin.current),
    // The views are New workspace's own drawer views: one drawer whose content swaps.
    nav: {
      page: ADD_PROJECT_PAGE_OF[drawerView] ?? null,
      go: (page) => transitionDrawer(page === null ? origin.current : ADD_PROJECT_VIEW_OF[page])
    }
  })
  useAddProjectBackClaim(flow)
  function open(way: AddProjectWay | 'choose', from: 'project' | 'form'): void {
    origin.current = from
    setOpened(true)
    flow.open(way)
  }
  // Groups list on the paired computer and every server it relays once it takes projects itself: a server
  // too old for folderWorkspace.create refuses the create, which says so.
  const paired = hosts[0]?.key === 'paired' ? hosts[0] : null
  const serverClients = args.serverClients ?? NO_SERVER_CLIENTS
  const groupHosts = useMemo<ProjectAdmissionHost[]>(
    () =>
      paired
        ? [
            paired,
            ...[...serverClients].map(([id, client]) => ({
              key: id,
              executionHost: id,
              client,
              label: serverLabels.get(id) ?? id
            }))
          ]
        : [],
    [paired, serverClients, serverLabels]
  )
  const { client, hostCapabilities } = args
  const noProjectOffer = useMemo<NoProjectOffer>(
    () =>
      client && hostCapabilities
        ? {
            state: hostCapabilities.includes(MOBILE_PROJECTLESS_THREADS_RUNTIME_CAPABILITY)
              ? 'ready'
              : 'update',
            host: { key: 'paired', client, label }
          }
        : null,
    [client, hostCapabilities, label]
  )
  const groupPick = useNewWorkspaceGroupPick({
    noProjectOffer,
    groupChoice: args.groupChoice,
    hosts: groupHosts,
    active: args.visible,
    repos: args.repos
  })
  return { flow, groupPick, available: hosts.length > 0, open }
}
