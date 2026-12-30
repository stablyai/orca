import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import { getConnectionExecutionHostId } from '#shared/execution-host/execution-host'
import type { RuntimeTerminalCreate } from '#shared/terminal/runtime/runtime-terminal-create-contract'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import { inferWorktreeIdFromPtyId } from '../../workspaces/catalog/runtime-worktree-path-identity'
import { deriveRemoteRuntimeTerminalCreateHandle } from '../identity/remote-runtime-terminal-create-identity'
import { RemoteRuntimeTerminalCreateIdempotency } from '../identity/remote-runtime-terminal-create-idempotency'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { PTY_CONTROLLER_LIST_TIMEOUT_MS } from '../lifecycle/pty-controller-inventory-budget'

export type RemoteTerminalCreatesHost = {
  resolveLaunchScope(
    selector: string,
    options: { wslUserAct?: boolean; materializePushTarget?: boolean }
  ): Promise<TerminalWorkspaceLaunchScope>
  getPtyController(): Pick<RuntimePtyController, 'listProcesses'> | null
  adoptTerminalHandle(ptyId: string, handle: string): void
  recordPty(
    ptyId: string,
    worktreeId: string,
    fields: Pick<
      Partial<RuntimePtyWorktreeRecord>,
      'connected' | 'incarnationId' | 'wslDistro' | 'isWsl'
    > & { title?: string }
  ): RuntimePtyWorktreeRecord
  issueHandle(pty: RuntimePtyWorktreeRecord): string
  reattach(ptyId: string): void
}

/** Lets a client repeat a terminal create whose reply it lost without starting a second terminal. */
export class RemoteTerminalCreates {
  private readonly idempotency = new RemoteRuntimeTerminalCreateIdempotency()

  constructor(private readonly host: RemoteTerminalCreatesHost) {}

  async dedupe(
    clientIdentity: string,
    worktreeSelector: string | undefined,
    clientMutationId: string | undefined,
    reconcileExisting: boolean,
    run: (
      canonicalWorktreeSelector: string | undefined,
      preAllocatedHandle: string | undefined
    ) => Promise<RuntimeTerminalCreate>,
    options: { wslUserAct?: boolean } = {}
  ): Promise<RuntimeTerminalCreate> {
    if (!clientMutationId || !worktreeSelector) {
      if (reconcileExisting) {
        throw new Error('runtime_unavailable')
      }
      return await run(worktreeSelector, undefined)
    }
    // Idempotency/reconcile lookup only: push-target materialization runs during creation after identity checks.
    const workspace = await this.host.resolveLaunchScope(worktreeSelector, {
      ...options,
      materializePushTarget: false
    })
    const canonicalWorktreeSelector = `id:${workspace.id}`
    const preAllocatedHandle = deriveRemoteRuntimeTerminalCreateHandle(
      clientIdentity,
      workspace.id,
      clientMutationId
    )
    return this.idempotency.run(clientIdentity, workspace.id, clientMutationId, async () => {
      if (reconcileExisting) {
        const adopted = await this.reconcile(
          workspace.id,
          preAllocatedHandle,
          // Scope SSH inventory to its host: aggregate listings silently omit unreachable relays and could respawn live work.
          workspace.connectionId ?? null
        )
        if (adopted) {
          return adopted
        }
      }
      return await run(canonicalWorktreeSelector, preAllocatedHandle)
    })
  }

  /** The terminal an earlier create left behind; null only when its host proves there is none. */
  async reconcile(
    worktreeId: string,
    terminalHandle: string,
    // Host-scoped inventory throws for unreachable SSH; aggregate omission cannot prove absence.
    connectionId?: string | null
  ): Promise<RuntimeTerminalCreate | null> {
    const controller = this.host.getPtyController()
    if (!controller?.listProcesses) {
      throw new Error('runtime_unavailable')
    }
    const listed = await withTimeoutResult(
      controller.listProcesses(
        connectionId === undefined ? undefined : getConnectionExecutionHostId(connectionId)
      ),
      PTY_CONTROLLER_LIST_TIMEOUT_MS
    )
    if (!listed.ok) {
      // Why: unknown inventory cannot prove the first create failed, so spawning could duplicate a live shell.
      throw new Error('runtime_unavailable')
    }
    const matches = listed.value.filter((session) => session.terminalHandle === terminalHandle)
    if (matches.length > 1) {
      throw new Error('terminal_create_identity_conflict')
    }
    if (matches.length === 0) {
      const sameWorktreeHasUnknownIdentity = listed.value.some(
        (session) =>
          physicalWorkspaceOf(session.worktreeId ?? inferWorktreeIdFromPtyId(session.id) ?? '') ===
            worktreeId && !session.terminalHandle
      )
      if (sameWorktreeHasUnknownIdentity) {
        // Why: older retained providers may list the first shell without its handle; absence is not authoritative in that shape.
        throw new Error('runtime_unavailable')
      }
      return null
    }
    const session = matches[0]
    // A teammate's own terminal is filed under their key and runs in the Home it is created in.
    const authoritativeWorktreeId = session.worktreeId ?? inferWorktreeIdFromPtyId(session.id)
    if (physicalWorkspaceOf(authoritativeWorktreeId ?? '') !== worktreeId) {
      // Why: a reused address or forged provider record must never adopt a PTY from another workspace.
      throw new Error('terminal_create_identity_conflict')
    }
    this.host.adoptTerminalHandle(session.id, terminalHandle)
    const pty = this.host.recordPty(session.id, authoritativeWorktreeId ?? worktreeId, {
      connected: true,
      title: session.title,
      ...(session.incarnationId ? { incarnationId: session.incarnationId } : {}),
      ...(session.wslDistro !== undefined
        ? { wslDistro: session.wslDistro, isWsl: session.wslDistro !== null }
        : {})
    })
    const adoptedHandle = this.host.issueHandle(pty)
    if (adoptedHandle !== terminalHandle) {
      throw new Error('terminal_create_identity_conflict')
    }
    // Same as inventory adoption: the stream carries this survivor's title and output.
    this.host.reattach(session.id)
    return {
      handle: adoptedHandle,
      ptyId: session.id,
      worktreeId,
      title: session.title || null,
      surface: 'background',
      isReattach: true
    }
  }
}
