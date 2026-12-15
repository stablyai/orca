import {
  getWorktreeRowIdentity,
  isSameWorktreeRow
} from './row-presentation/worktree-host-row-identity'
import type { HostWorktreeActionsArgs } from '../host-screen/host-worktree-actions-contract'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import type { MobileViewState } from './workspace-list/workspace-view-settings'
import { randomUUID } from 'expo-crypto'
import { resolveProjectPreferenceKey } from '../../../src/shared/project-preference-identity'
import {
  PERSONAL_PROJECT_ORDER_CAPABILITY,
  newerPersonalProjectOrder,
  type PersonalProjectOrder
} from '../../../src/shared/personal-project-order'
import type { ServedProjectSections } from './project-sections/project-sections-operations'
import { projectOpenWrite, worktreeActivate } from '../host-screen/host-screen-operations'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { readMirroredKeyOrStore } from '../storage/mirrored-storage-keys'
import { LAST_VISITED_WORKTREE_STORAGE_KEY } from './navigation/last-visited-worktree-repo'
import { readLastVisitedWorktreeOnHost } from './navigation/last-visited-worktree-by-host'
import type { Worktree } from './workspace-list/workspace-list-types'

const writer = randomUUID()
let seq = 0
const lastActivatedProject = new WeakMap<RpcClient, string>()

type PersonalOpening = () => Promise<PersonalProjectOrder | undefined>
type PersonalOpeningArgs = {
  hostId: string | undefined
  client: RpcClient | null
  capabilities: readonly string[]
  catalog: ServedProjectSections | null
  target: Worktree | Pick<Worktree, 'worktreeId' | 'hostId'>
  rows: readonly Worktree[]
}

/** Null at once for a host without personal order, so opening its workspace never waits. */
export function captureMobilePersonalOpening(
  args: PersonalOpeningArgs
): Promise<PersonalOpening | null> | null {
  return args.capabilities.includes(PERSONAL_PROJECT_ORDER_CAPABILITY)
    ? capturePersonalOpening(args)
    : null
}

export function captureHostListPersonalOpening(
  args: Pick<
    HostWorktreeActionsArgs,
    'client' | 'hostId' | 'hostCapabilities' | 'projectCatalog' | 'state'
  >,
  selected: Parameters<typeof getWorktreeRowIdentity>[0]
): Promise<PersonalOpening | null> | null {
  const { client, hostId, hostCapabilities, projectCatalog, state } = args
  const rows = [...state.worktrees, ...state.serverWorkspaces.worktrees]
  const identity = getWorktreeRowIdentity(selected)
  const target = rows.find((row) => getWorktreeRowIdentity(row) === identity)
  return target
    ? captureMobilePersonalOpening({
        client,
        hostId,
        capabilities: hostCapabilities,
        catalog: projectCatalog ?? state.servedProjectSections,
        rows,
        target
      })
    : null
}

async function capturePersonalOpening(args: PersonalOpeningArgs): Promise<PersonalOpening | null> {
  const target =
    'repoId' in args.target
      ? args.target
      : args.rows.find((row) => isSameWorktreeRow(row, args.target))
  if (
    !args.client ||
    !args.hostId ||
    !args.catalog ||
    !target ||
    target.workspaceKind === 'folder-workspace'
  ) {
    return null
  }
  const projectKey = resolveProjectPreferenceKey(
    target.repoId,
    args.catalog.setups,
    target.hostId ?? 'local'
  )
  if (!projectKey) {
    return null
  }
  const previous = readLastVisitedWorktreeOnHost(
    await readMirroredKeyOrStore(LAST_VISITED_WORKTREE_STORAGE_KEY).catch(() => null),
    args.hostId
  )
  const previousRow = previous
    ? args.rows.find(
        (row) =>
          row.worktreeId === previous.worktreeId &&
          (row.hostId ?? 'local') === (previous.executionHost ?? 'local')
      )
    : undefined
  const storedPreviousProjectKey = previousRow
    ? resolveProjectPreferenceKey(
        previousRow.repoId,
        args.catalog.setups,
        previousRow.hostId ?? 'local'
      )
    : null
  const client = args.client
  const opId = { writer, seq: ++seq }
  let recorded: Promise<PersonalProjectOrder | undefined> | undefined
  return () => {
    if (recorded) {
      return recorded
    }
    const previousProjectKey = lastActivatedProject.get(client) ?? storedPreviousProjectKey
    lastActivatedProject.set(client, projectKey)
    recorded =
      projectKey === previousProjectKey
        ? Promise.resolve(undefined)
        : projectOpenWrite
            .request(client, { projectKey, previousProjectKey, opId })
            .then((reply) => {
              const result = projectOpenWrite.interpret(reply)
              if (!result.accepted) {
                throw new Error('project_open_refused')
              }
              return result.value.personalProjectOrder
            })
    return recorded
  }
}

export function isAcknowledgedWorkspaceActivation(value: unknown): boolean {
  return (
    typeof value === 'object' && value !== null && 'activated' in value && value.activated === true
  )
}

/** The activation reply handler that records an acknowledged opening in this view. */
export function acknowledgeMobilePersonalOpening(
  opening: PersonalOpening | null,
  state: {
    clientRef: { current: RpcClient | null }
    viewRef: { current: MobileViewState }
    setView: (view: MobileViewState) => void
  },
  client: RpcClient | null
): (reply: RpcResponse) => Promise<void> {
  return async (reply) => {
    const activation = worktreeActivate.interpret(reply)
    if (!activation.accepted || !isAcknowledgedWorkspaceActivation(activation.value)) {
      return
    }
    const order = await opening?.()
    if (!order || state.clientRef.current !== client) {
      return
    }
    const next = {
      ...state.viewRef.current,
      personalProjectOrder: newerPersonalProjectOrder(
        state.viewRef.current.personalProjectOrder,
        order
      )
    }
    state.viewRef.current = next
    state.setView(next)
  }
}
