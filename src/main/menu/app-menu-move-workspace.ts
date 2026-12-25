import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import {
  workspaceIdentityOf,
  type WindowClaim,
  type WindowWorkspaceRef
} from '../../shared/window-ownership/window-claims'
import { isSoleNonFloatingClaim } from '../../shared/window-ownership/window-move-planner'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../shared/workspace/identity/workspace-scope'
import type {
  ClaimOptions,
  ClaimResult,
  ClaimTarget,
  OwnershipMoveFailedNotice
} from '../../shared/window-ownership/window-ownership-contracts'

/** Resolve a local bot owning `ref`, if any, for Window menu pop-out. */
export function resolveLocalBotForWorkspaceRef(
  bots: readonly { readonly id: string; readonly folderWorkspaceId: string }[] | undefined,
  ref: WindowWorkspaceRef,
  folderWorkspaceKeyOf: (id: string) => string
): { readonly botId: string } | null {
  const bot = bots?.find(
    (entry) => folderWorkspaceKeyOf(entry.folderWorkspaceId) === ref.workspaceKey
  )
  return bot ? { botId: bot.id } : null
}

const claimMatchesActive =
  (active: WindowWorkspaceRef) =>
  (claim: WindowClaim): boolean =>
    (claim.kind === 'bot' &&
      claim.hostId === active.hostId &&
      claim.homeWorkspaceKey === active.workspaceKey) ||
    (claim.kind === 'workspace' &&
      claim.hostId === active.hostId &&
      claim.workspaceKey === active.workspaceKey)

/** Whether "Move Workspace to New Window" can pop out the focused window's active workspace. */
export function canMoveWorkspaceToNewWindowFromFocused(params: {
  readonly ownership:
    | {
        activeWorkspaceOf(windowKey: string): WindowWorkspaceRef | null
        claimsSnapshot(): {
          readonly claims: readonly {
            readonly windowKey: string
            readonly claims: readonly WindowClaim[]
          }[]
        }
      }
    | undefined
  readonly focusedWindowKey: string | null
  readonly focusedWindowKind: string | null
}): boolean {
  const { ownership, focusedWindowKey, focusedWindowKind } = params
  if (!ownership || !focusedWindowKey) {
    return false
  }
  if (focusedWindowKind !== 'bot' && focusedWindowKind !== 'workspace') {
    return true
  }
  const active = ownership.activeWorkspaceOf(focusedWindowKey)
  if (!active) {
    return false
  }
  const windowClaims = ownership
    .claimsSnapshot()
    .claims.find((entry) => entry.windowKey === focusedWindowKey)?.claims
  return !isSoleNonFloatingClaim(windowClaims, claimMatchesActive(active))
}

/** Execute "Move Workspace to New Window" and surface refusal feedback instead of silently doing nothing. */
export async function executeMoveWorkspaceToNewWindowFromMenu(params: {
  readonly ownership:
    | {
        activeWorkspaceOf(windowKey: string): WindowWorkspaceRef | null
        claim(item: WindowClaim, target: ClaimTarget, opts: ClaimOptions): Promise<ClaimResult>
        claimsSnapshot?(): {
          readonly claims: readonly {
            readonly windowKey: string
            readonly claims: readonly WindowClaim[]
          }[]
        }
      }
    | undefined
  readonly focusedWindowKey: string | null
  readonly focusedWindowKind: string | null
  readonly localBots?: readonly { readonly id: string; readonly folderWorkspaceId: string }[]
  readonly getLocalBotGroups?: () => readonly {
    readonly id: string
    readonly folderWorkspaceId: string
  }[]
  readonly resolveBotForWorkspace?: (ref: WindowWorkspaceRef) => { readonly botId: string } | null
  readonly onRemoteFolderWorkspace?: (ref: WindowWorkspaceRef) => void
  readonly sendMoveFailed: (notice: OwnershipMoveFailedNotice) => void
}): Promise<boolean> {
  const {
    ownership,
    focusedWindowKey,
    localBots,
    getLocalBotGroups,
    resolveBotForWorkspace,
    onRemoteFolderWorkspace,
    sendMoveFailed
  } = params
  if (!ownership || !focusedWindowKey) {
    return false
  }
  const activeWorkspace = ownership.activeWorkspaceOf(focusedWindowKey)
  if (!activeWorkspace) {
    sendMoveFailed({ workspaces: [], targetWindowKey: '', reason: 'no_active_workspace' })
    return false
  }
  const snapshotClaims = ownership.claimsSnapshot?.().claims ?? []
  const windowClaims = snapshotClaims.find((entry) => entry.windowKey === focusedWindowKey)?.claims
  if (isSoleNonFloatingClaim(windowClaims, claimMatchesActive(activeWorkspace))) {
    // Already viewing this window's sole non-floating claim.
    return false
  }
  // Reuse any matching live bot/group claim (including paired groups) before falling back to local catalogs.
  const liveBotClaim = snapshotClaims
    .flatMap((entry) => entry.claims)
    .find(
      (candidate): candidate is Extract<WindowClaim, { kind: 'bot' }> =>
        candidate.kind === 'bot' &&
        candidate.hostId === activeWorkspace.hostId &&
        candidate.homeWorkspaceKey === activeWorkspace.workspaceKey
    )
  // Main does not hold paired-host bot folder IDs; let the focused renderer classify remote folder homes.
  if (
    !liveBotClaim &&
    activeWorkspace.hostId !== LOCAL_EXECUTION_HOST_ID &&
    parseWorkspaceKey(activeWorkspace.workspaceKey)?.type === 'folder' &&
    onRemoteFolderWorkspace
  ) {
    onRemoteFolderWorkspace(activeWorkspace)
    return true
  }
  const botMatch = liveBotClaim
    ? { botId: liveBotClaim.botId }
    : (resolveBotForWorkspace?.(activeWorkspace) ??
      (activeWorkspace.hostId === LOCAL_EXECUTION_HOST_ID
        ? (resolveLocalBotForWorkspaceRef(localBots, activeWorkspace, folderWorkspaceKey) ??
          resolveLocalBotForWorkspaceRef(
            getLocalBotGroups?.(),
            activeWorkspace,
            folderWorkspaceKey
          ))
        : null))
  const claim: WindowClaim = botMatch
    ? {
        kind: 'bot',
        hostId: activeWorkspace.hostId,
        homeWorkspaceKey: activeWorkspace.workspaceKey,
        botId: botMatch.botId
      }
    : {
        kind: 'workspace',
        hostId: activeWorkspace.hostId,
        workspaceKey: activeWorkspace.workspaceKey
      }
  const result = await ownership.claim(claim, 'new-window', { cause: 'user', select: true })
  // commit_failed already emits ownership:moveFailed inside the commit rollback.
  if (!result.ok && result.code !== 'commit_failed') {
    sendMoveFailed({
      workspaces: [workspaceIdentityOf(activeWorkspace.hostId, activeWorkspace.workspaceKey)],
      targetWindowKey: '',
      reason: result.code
    })
  }
  return result.ok
}

/** Backend menu command wrapper returning any remote-folder delegation for main to forward. */
export async function executeMoveWorkspaceFromBackendMenu(params: {
  readonly ownership: Parameters<typeof executeMoveWorkspaceToNewWindowFromMenu>[0]['ownership']
  readonly windowKey: string
  readonly kind: string
  readonly localBots?: readonly { readonly id: string; readonly folderWorkspaceId: string }[]
  readonly getLocalBotGroups?: () => readonly {
    readonly id: string
    readonly folderWorkspaceId: string
  }[]
  readonly sendMoveFailed: (notice: OwnershipMoveFailedNotice) => void
}): Promise<{ readonly remoteFolder: WindowWorkspaceRef } | null> {
  let remoteFolder: WindowWorkspaceRef | undefined
  await executeMoveWorkspaceToNewWindowFromMenu({
    ownership: params.ownership,
    focusedWindowKey: params.windowKey,
    focusedWindowKind: params.kind,
    localBots: params.localBots,
    getLocalBotGroups: params.getLocalBotGroups,
    onRemoteFolderWorkspace: (ref) => {
      remoteFolder = ref
    },
    sendMoveFailed: params.sendMoveFailed
  })
  return remoteFolder ? { remoteFolder } : null
}
