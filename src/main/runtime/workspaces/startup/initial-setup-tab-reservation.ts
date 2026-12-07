import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { WorkspaceCreatorProvenance } from '../../../../shared/worktree/types'

export const INITIAL_SETUP_PAIRED_CREATE_TTL_MS = 30_000

export type InitialSetupTabOwner =
  | { kind: 'agent-launch' }
  | {
      kind: 'paired-create'
      creatorDeviceId: string
      agent: TuiAgent
      createdAt: number
    }

export type InitialSetupTabReservation =
  | { kind: 'agent-launch'; tabId: string; launchId: string }
  | {
      kind: 'paired-create'
      tabId: string
      creatorDeviceId: string
      agent: TuiAgent
      createdAt: number
    }

export type InitialSetupTabClaim = {
  agent: StructuredAgentId
  initialSetupLaunchId?: string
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
    creatorProvenance?: WorkspaceCreatorProvenance
  }
  activate?: boolean
  runHooks?: boolean
  creatorProvenance?: WorkspaceCreatorProvenance
}): InitialSetupTabOwner | undefined {
  if (args.promisedAgentChat === true) {
    return { kind: 'agent-launch' }
  }
  const activate = args.request?.activate ?? args.activate
  const runHooks = args.request?.runHooks ?? args.runHooks
  const creatorProvenance = args.request?.creatorProvenance ?? args.creatorProvenance
  if (
    args.createdWithAgent !== undefined &&
    activate !== true &&
    runHooks !== true &&
    creatorProvenance?.kind === 'paired-device'
  ) {
    return {
      kind: 'paired-create',
      creatorDeviceId: creatorProvenance.deviceId,
      agent: args.createdWithAgent,
      createdAt: Date.now()
    }
  }
  return undefined
}

/** Match an initial chat publication against the Setup tab reserved by the same workspace creation. */
export function matchesInitialSetupTabReservation(
  reservation: InitialSetupTabReservation,
  claim: InitialSetupTabClaim,
  now = Date.now()
): boolean {
  if (reservation.kind === 'agent-launch') {
    return (
      claim.initialSetupLaunchId !== undefined &&
      claim.initialSetupLaunchId === reservation.launchId
    )
  }
  return (
    claim.creatorDeviceId !== undefined &&
    claim.creatorDeviceId === reservation.creatorDeviceId &&
    claim.agent === reservation.agent &&
    now - reservation.createdAt <= INITIAL_SETUP_PAIRED_CREATE_TTL_MS
  )
}
