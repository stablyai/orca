import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { WorkspaceCreatorProvenance } from '../../../../shared/worktree/types'

export type InitialSetupTabOwner = {
  promisedAgentChat?: boolean
  creationId?: string
  creatorDeviceId?: string
}

export type InitialSetupTabReservation =
  | { kind: 'agent-launch'; tabId: string; launchId: string }
  | { kind: 'workspace-creation'; tabId: string; creationId: string; creatorDeviceId: string }

export type InitialSetupTabClaim = {
  initialSetupLaunchId?: string
  workspaceCreationId?: string
  creatorDeviceId?: string
}

export type ReservedSetupPane = { pane: { tabId: string; leafId: string }; release: () => void }
export type ReserveInitialSetupTab = (
  worktreeId: string,
  owner: InitialSetupTabOwner
) => ReservedSetupPane | undefined

export function reserveInitialSetupPane(
  host: { reserveInitialSetupTab?: ReserveInitialSetupTab },
  args: {
    worktreeId: string
    hasStartupTerminal: boolean
    initialSetupOwner?: InitialSetupTabOwner
  },
  defaultTabCount: number
): ReservedSetupPane | undefined {
  return args.initialSetupOwner && !args.hasStartupTerminal && defaultTabCount === 0
    ? host.reserveInitialSetupTab?.(args.worktreeId, args.initialSetupOwner)
    : undefined
}

export function resolveInitialSetupTabOwner(args: {
  promisedAgentChat?: boolean
  createdWithAgent?: TuiAgent
  request?: {
    activate?: boolean
    runHooks?: boolean
    creationId?: string
    creatorProvenance?: WorkspaceCreatorProvenance
  }
  activate?: boolean
  runHooks?: boolean
  creationId?: string
  creatorProvenance?: WorkspaceCreatorProvenance
}): InitialSetupTabOwner | undefined {
  const activate = args.request?.activate ?? args.activate
  const runHooks = args.request?.runHooks ?? args.runHooks
  const creationId = args.request?.creationId ?? args.creationId
  const creatorProvenance = args.request?.creatorProvenance ?? args.creatorProvenance
  const pairedCreate =
    (args.promisedAgentChat === true || args.createdWithAgent !== undefined) &&
    activate !== true &&
    runHooks !== true &&
    creatorProvenance?.kind === 'paired-device' &&
    creationId !== undefined
      ? { creationId, creatorDeviceId: creatorProvenance.deviceId }
      : undefined
  if (args.promisedAgentChat === true || pairedCreate) {
    return {
      ...(args.promisedAgentChat === true ? { promisedAgentChat: true } : {}),
      ...pairedCreate
    }
  }
  return undefined
}

/** Match an initial chat publication against the Setup tab reserved by the same workspace creation. */
export function matchesInitialSetupTabReservation(
  reservation: InitialSetupTabReservation,
  claim: InitialSetupTabClaim
): boolean {
  if (reservation.kind === 'agent-launch') {
    return (
      claim.initialSetupLaunchId !== undefined &&
      claim.initialSetupLaunchId === reservation.launchId
    )
  }
  return (
    claim.workspaceCreationId !== undefined &&
    claim.workspaceCreationId === reservation.creationId &&
    claim.creatorDeviceId !== undefined &&
    claim.creatorDeviceId === reservation.creatorDeviceId
  )
}
