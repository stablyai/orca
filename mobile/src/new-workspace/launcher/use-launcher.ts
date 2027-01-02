import { useLauncherAttachments } from './use-launcher-attachments'
import type { useLauncherDraft } from './use-launcher-draft'
import { useLayoutEffect, useRef } from 'react'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { LastVisitedWorktreeOnHost } from '../../worktree/row-presentation/host-list-highlight'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { MobileWorkspaceRepo } from '../creation/forms/new-worktree-modal-types'
import type { useNewWorkspaceAgentSelection } from '../creation/runtime/use-new-workspace-agent-selection'
import { useLauncherFrame } from './launcher-frame'
import { launcherBotQuery } from './launcher-bot-query'
import { draftCheckout } from './launcher-draft-project'
import { onLauncherProjectRestored } from './launcher-sent-drafts'
import { launcherPlaceName } from './launcher-places'
import type { LauncherPickerBack } from './launcher-navigation'
import type { StartedThread } from './start-launcher-thread'
import { useLauncherBots } from './use-launcher-bots'
import { useLauncherModels } from './use-launcher-models'
import { useLauncherPlace, type useLauncherRows } from './use-launcher-place'
import { useLauncherThreadStart } from './use-launcher-thread-start'

/** Who does the work and where, beyond a new workspace on its agent's default model. */
export function useLauncher(args: {
  hostId: string | undefined
  /** The project's own computer. */
  client: RpcClient | null
  desktopClient: RpcClient | null
  catalog: ReturnType<typeof useLauncherRows>
  serverClients: ReadonlyMap<ExecutionHostId, RpcClient> | undefined
  hostLabelById: ReadonlyMap<ExecutionHostId, string> | undefined
  executionHostId: ExecutionHostId
  settingsPending: boolean
  projectCapabilities: readonly string[] | undefined
  desktopCapabilities: readonly string[] | undefined
  savedModelLists: boolean | undefined
  repoServer: ExecutionHostId | undefined
  agentSelection: ReturnType<typeof useNewWorkspaceAgentSelection>
  /** False in a folder's form, which makes that folder's worktrees and nothing else. */
  startsThreads: boolean
  lockAutoSelection: () => void
  lastVisit: LastVisitedWorktreeOnHost | null
  desktopRows: readonly Worktree[] | undefined
  repo: MobileWorkspaceRepo | null
  hasSource: boolean
  /** The menu or sheet now open. */
  open: string
  hostSettings: unknown
  draft: Omit<ReturnType<typeof useLauncherDraft>, 'sendDraft'>
  hasUploadTarget: boolean
  connectionId: string | null
  setError: (error: string) => void
  onStarted: (thread: StartedThread, executionHost?: ExecutionHostId) => void
}) {
  const t = useMobileTranslation()
  const { client, desktopClient, hostId, repo, repoServer, startsThreads } = args
  const { shownPlace } = args.draft
  const workspace = useLauncherPlace({
    catalog: args.catalog,
    lastVisit: args.open === 'form' ? args.lastVisit : null,
    hasSource: args.hasSource,
    // One picked with no text was only for that opening.
    saved: args.draft.status === 'loaded' && !args.draft.knownEmpty ? args.draft.place : '',
    setSaved: args.draft.setPlace
  })
  const { shown } = workspace
  const onPlaceShown = useLauncherFrame()?.place.onShown
  useLayoutEffect(() => {
    shownPlace.current = shown
    if (hostId) {
      onPlaceShown?.(hostId, shown)
    }
  }, [hostId, shown, shownPlace, onPlaceShown])
  const { setPicked } = args.catalog
  const draftKey = args.draft.task.key
  // A recovered text goes back to its own place, even if the last visit is in the same repo.
  useLayoutEffect(
    () =>
      onLauncherProjectRestored((key) => {
        if (key === draftKey) {
          setPicked(null)
        }
      }),
    [draftKey, setPicked]
  )
  const placement = {
    ...workspace,
    choose: (worktreeId: string | null, asParent = false) => {
      if (repo && args.catalog.enabled) {
        args.draft.setProject(draftCheckout(repo))
      }
      workspace.choose(worktreeId, asParent)
    }
  }
  const { place, parent } = placement
  const { lockAutoSelection } = args
  // Once the last workspace is shown, losing its server must not redirect Start to another project.
  useLayoutEffect(() => {
    if (place || parent) {
      lockAutoSelection()
    }
  }, [place, parent, lockAutoSelection])
  const models = useLauncherModels({
    hostId,
    draft: args.draft,
    client,
    executionHostId: args.executionHostId,
    hostSettings: args.hostSettings,
    capabilities: args.projectCapabilities,
    settingsPending: args.settingsPending,
    savedModelLists: args.savedModelLists,
    agents: args.agentSelection.picker.options,
    selectedAgent: args.agentSelection.selectedAgent,
    createsWorktree: place === null,
    startsIn: place ? `id:${place.worktreeId}` : repo ? `path:${repo.path}` : undefined,
    browsing: args.open === 'agent'
  })
  const bots = useLauncherBots({
    enabled: startsThreads,
    draft: args.draft,
    desktopCapabilities: args.desktopCapabilities,
    browsing: args.open === 'agent' || launcherBotQuery(args.draft.prompt) !== null,
    client: desktopClient,
    hostId,
    serverClients: args.serverClients,
    hostLabelById: args.hostLabelById,
    rows: args.desktopRows
  })
  const attachments = useLauncherAttachments({
    draft: args.draft,
    client,
    desktopClient,
    executionHostId: args.executionHostId,
    connectionId: args.connectionId,
    bot: bots.bot,
    recipient: bots.pickedKey,
    awaitingTarget: bots.awaiting || (!bots.bot && !args.hasUploadTarget),
    setError: args.setError
  })
  const threadStart = useLauncherThreadStart({
    client,
    desktopClient,
    hostId,
    repoServer,
    place,
    placeName: place ? launcherPlaceName(place, repo?.kind !== 'folder', t) : '',
    project: repo?.displayName ?? '',
    hostLabelById: args.hostLabelById,
    bot: bots.bot,
    agent: args.agentSelection.selectedAgent.id,
    prompt: attachments.prompt,
    photos: attachments.photos,
    sessionOptions: models.sessionOptions,
    hostSettings: args.hostSettings,
    draftKey,
    settleDraft: args.draft.settleDraft,
    setError: args.setError,
    onStarted: args.onStarted
  })
  const agentBack: LauncherPickerBack = useRef(null)
  return { models, placement, bots, threadStart, agentBack, attachments }
}
