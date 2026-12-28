import { useRef } from 'react'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { MobileWorkspaceRepo } from '../creation/forms/new-worktree-modal-types'
import type { useNewWorkspaceAgentSelection } from '../creation/runtime/use-new-workspace-agent-selection'
import { launcherBotQuery } from './launcher-bot-query'
import { launcherPlaceName } from './launcher-places'
import type { LauncherPickerBack } from './launcher-navigation'
import type { StartedThread } from './start-launcher-thread'
import { useLauncherBots } from './use-launcher-bots'
import { useLauncherModels } from './use-launcher-models'
import { useLauncherPlace } from './use-launcher-place'
import { useLauncherThreadStart } from './use-launcher-thread-start'

/** Who does the work and where, beyond a new workspace on its agent's default model. */
export function useLauncher(args: {
  hostId: string | undefined
  /** The project's own computer. */
  client: RpcClient | null
  desktopClient: RpcClient | null
  hostCapabilities: readonly string[] | undefined
  serverClients: ReadonlyMap<ExecutionHostId, RpcClient> | undefined
  hostLabelById: ReadonlyMap<ExecutionHostId, string> | undefined
  executionHostId: ExecutionHostId
  savedModelLists: boolean | undefined
  repoServer: ExecutionHostId | undefined
  agentSelection: ReturnType<typeof useNewWorkspaceAgentSelection>
  /** False in a folder's form, which makes that folder's worktrees and nothing else. */
  startsThreads: boolean
  /** False while a project group is picked: it always makes its own workspace. */
  offersPlaces: boolean
  desktopRows: readonly Worktree[] | undefined
  repo: MobileWorkspaceRepo | null
  hasSource: boolean
  /** The menu or sheet now open. */
  open: string
  hostSettings: unknown
  prompt: string
  onPromptSent: (prompt: string) => void
  setError: (error: string) => void
  onStarted: (thread: StartedThread, executionHost?: ExecutionHostId) => void
}) {
  const t = useMobileTranslation()
  const { client, desktopClient, hostId, repo, repoServer, startsThreads } = args
  const placement = useLauncherPlace({
    enabled: startsThreads && args.offersPlaces,
    desktopClient,
    hostId,
    hostCapabilities: args.hostCapabilities,
    repoServer,
    desktopRows: args.desktopRows,
    repo,
    hasSource: args.hasSource,
    browsing: args.open === 'place'
  })
  const { place } = placement
  const models = useLauncherModels({
    hostId,
    client,
    executionHostId: args.executionHostId,
    savedModelLists: args.savedModelLists,
    agents: args.agentSelection.picker.options,
    selectedAgent: args.agentSelection.selectedAgent,
    createsWorktree: place === null,
    browsing: args.open === 'agent'
  })
  const bots = useLauncherBots({
    enabled: startsThreads,
    browsing: args.open === 'agent' || launcherBotQuery(args.prompt) !== null,
    client: desktopClient,
    hostId,
    serverClients: args.serverClients,
    hostLabelById: args.hostLabelById,
    rows: args.desktopRows
  })
  const threadStart = useLauncherThreadStart({
    client,
    desktopClient,
    hostId,
    repoServer,
    place,
    placeName: place ? launcherPlaceName(place, repo?.kind !== 'folder', t) : '',
    bot: bots.bot,
    agent: args.agentSelection.selectedAgent.id,
    prompt: args.prompt,
    sessionOptions: models.sessionOptions,
    hostSettings: args.hostSettings,
    onPromptSent: args.onPromptSent,
    setError: args.setError,
    onStarted: args.onStarted
  })
  const agentBack: LauncherPickerBack = useRef(null)
  return { models, placement, bots, threadStart, agentBack }
}
