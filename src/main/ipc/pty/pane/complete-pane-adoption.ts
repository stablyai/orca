import { ptyHookSettings } from '../../../agent-hooks/installation/agent-hook-host-settings'
import { installManagedAgentHooks } from '../../../agent-hooks/installation/managed-agent-hook-controls'
import { pluginAgents } from '../../../agent-hooks/installation/managed-agent-hook-status-report'
import { restorePluginFolders } from '../host-env/opencode-config'
import { readTerminalStartFailure } from '../../../../shared/terminal/pty/lifecycle/terminal-start-failure'
import {
  getPtyEffectiveShell,
  isNativeWindowsLocalPtySpawn,
  markNativeWindowsConptyPty
} from '../../../runtime/terminal/output/terminal-model-query-authority'
import { registerPty } from '../../../memory/pty-registry'
import { spawnWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import { createTerminalSessionStateSaveFailureMessage } from '../../../../shared/workspace-session/terminal-session-state-save-failure'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'

import {
  type StablePaneSpawnContext,
  type StablePaneOwner,
  persistAdmittedStablePaneBinding
} from './stable-owner'
import { attemptStablePaneAttach } from './stable-pane-attach'
import { PaneOwnerContentionError } from './pane-spawn-operation'
import { admitPtySpawnOwnership, registerPersistedPtySpawn } from './spawn-registration'
import {
  assertSpawnReplyWasLive,
  seedTerminalRestoreRecordsFromSpawnResult
} from './agent-session-owners'
import { seedHeadlessTerminalFromSpawnResult } from './terminal-spawn-restore'
import { admitProviderReattachLaunchIdentity, reattachLaunchBinding } from './launch-authority'
import { ensureWslHookRelayForReattach } from '../../../agent-hooks/wsl-relay/wsl-hook-relay-reattach'
import { wslLocalPtyPresence } from '../../../agent-hooks/wsl-relay/wsl-local-pty-presence'
import '../spawn/spawn-outcome'
import { providerSnapshotLead } from '../../../runtime/terminal/output/provider-sequence-reconciliation'
import { provenSpawnResponse } from '../../../../shared/terminal/pty/lifecycle/terminal-spawn-response'
import { ptySizes } from '../delivery/visibility-state'
import {
  resolveCommittedPtySize,
  reflowHeadlessTerminalToCommittedGrid
} from '../delivery/attached-pty-size'
import { rememberPaneKeyForPty } from './key-state'
import {
  pendingByPaneKey,
  pendingPtyIdBySerializerGeneration,
  rendererSerializerReadiness
} from './serializer-state'

let pluginInstallPending = false

export async function completePaneAdoption(
  args: StablePaneSpawnContext & {
    owner: StablePaneOwner
    worktreeId: string
    preAllocatedHandle?: string
    renderer?: boolean
  }
) {
  const { runtime, owner } = args
  const paneKey = makePaneKey(owner.tabId, owner.leafId)
  const adoptTarget = spawnWorktreeTarget(args.worktreeId, args.connectionId)
  if (adoptTarget) {
    runtime?.windowOwnership?.bindPty(
      owner.ptyId,
      workspaceIdentityOf(adoptTarget.hostId, adoptTarget.id),
      owner.tabId
    )
  }
  const cachedBeforeAttach = ptySizes.get(owner.ptyId)
  const claim = runtime?.beginPtyRegistration?.(owner.ptyId, owner.runtimeIncarnationId)
  runtime?.preparePtyExecutionContext?.(owner.ptyId, null, {
    preserveExisting: true
  })
  const beforeAttach = runtime?.getPtyOutputSequence?.(owner.ptyId) ?? 0
  const initial = args.connectionId ? undefined : args.store?.getSettings?.()
  let incarnationId = owner.incarnationId
  try {
    const attempt = await attemptStablePaneAttach(args)
    if ('lostTo' in attempt) {
      throw new PaneOwnerContentionError()
    }
    if ('absent' in attempt) {
      return null
    }
    const result = attempt.attached.result
    if (args.spawnOptions.signal?.aborted) {
      throw new Error('client_disconnected')
    }
    incarnationId = result.incarnationId
    const assertClaim = () => {
      if (claim && !runtime?.narrowPtyRegistration(result.id, claim, result.incarnationId)) {
        throw new PaneOwnerContentionError()
      }
    }
    assertClaim()
    assertSpawnReplyWasLive(result)
    runtime?.assertPtyRegistrationAllowed?.(result.id, result.incarnationId)
    const beforeReconcile = runtime?.getPtyOutputSequence?.(result.id) ?? 0
    const continuedSnapshotSeq = result.providerSequence
      ? runtime?.resolveProviderSnapshotSequence?.(result.id, result.providerSequence, beforeAttach)
      : undefined
    const snapshotSeq = result.providerSequence
      ? runtime?.synchronizePtyOutputSequenceFromProvider?.(
          result.id,
          result.providerSequence,
          beforeAttach
        )
      : undefined
    ensureWslHookRelayForReattach(result, args.connectionId)
    if (result.wslDistro && !args.connectionId) {
      wslLocalPtyPresence.noteLive(result.id, result.wslDistro)
    }
    runtime?.preparePtyExecutionContext?.(result.id, result.wslDistro ?? null, {
      preserveExisting: result.wslDistro === undefined
    })
    admitPtySpawnOwnership(runtime, result)
    if (
      !result.wslDistro &&
      isNativeWindowsLocalPtySpawn({
        connectionId: args.connectionId,
        cwd: args.spawnOptions.cwd,
        shellOverride: args.spawnOptions.shellOverride
      })
    ) {
      markNativeWindowsConptyPty(result.id)
    }
    seedHeadlessTerminalFromSpawnResult(runtime, result)
    seedTerminalRestoreRecordsFromSpawnResult(runtime, result)
    try {
      await persistAdmittedStablePaneBinding({
        store: args.store,
        owner,
        result,
        worktreeId: args.worktreeId,
        startupCwd: args.spawnOptions.cwd,
        connectionId: args.connectionId
      })
    } catch (error) {
      if (
        error instanceof PaneOwnerContentionError ||
        (error instanceof Error && error.message === 'terminal_pane_owner_changed')
      ) {
        throw new PaneOwnerContentionError()
      }
      throw Object.assign(new Error(createTerminalSessionStateSaveFailureMessage(error)), {
        agentSessionOperationOutcome: 'unknown' as const
      })
    }
    assertClaim()
    const terminalHandle = owner.handle ?? args.preAllocatedHandle
    const rejected = registerPersistedPtySpawn(
      runtime,
      args.store,
      claim,
      { ...result, isReattach: true },
      result.id,
      args.worktreeId,
      args.connectionId ?? null,
      {
        tabId: owner.tabId,
        leafId: owner.leafId,
        ...(terminalHandle ? { terminalHandle } : {}),
        ...(result.incarnationId ? { incarnationId: result.incarnationId } : {}),
        providerReattachLaunchIdentity: admitProviderReattachLaunchIdentity(result) ?? undefined,
        ...reattachLaunchBinding({ ...result, isReattach: true })
      }
    )
    const cachedShell = getPtyEffectiveShell(result.id)
    const effectiveShellOverride = !args.connectionId
      ? result.wslDistro
        ? 'wsl.exe'
        : result.wslDistro === null
          ? cachedShell && !/(?:^|[/\\])wsl(?:\.exe)?$/i.test(cachedShell)
            ? cachedShell
            : undefined
          : cachedShell
      : undefined
    const provedSnapshotSeq =
      continuedSnapshotSeq ??
      (beforeReconcile <= beforeAttach && snapshotSeq !== undefined && result.providerSequence
        ? snapshotSeq + providerSnapshotLead(result.providerSequence)
        : undefined)
    const response = {
      ...provenSpawnResponse(result, provedSnapshotSeq),
      ...(effectiveShellOverride ? { effectiveShellOverride } : {})
    }
    if (rejected) {
      try {
        await rejected
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'agent_session_exited_during_start') {
          throw error
        }
        return {
          result: response,
          outcome: {
            kind: 'registration-exited' as const,
            result: response,
            terminalStartFailure: readTerminalStartFailure(error)
          },
          owner,
          materialized: true as const
        }
      }
    }
    runtime?.noteTerminalSpawnCommit?.(result)
    if (!owner.handle && terminalHandle) {
      runtime?.registerPreAllocatedHandleForPty?.(result.id, terminalHandle)
    }
    const committedSize = resolveCommittedPtySize({
      result,
      requested: args.spawnOptions,
      cachedBeforeAttach
    })
    ptySizes.set(result.id, committedSize)
    reflowHeadlessTerminalToCommittedGrid({
      result,
      committedSize,
      reflowHeadlessTerminalToPtyGrid: runtime?.reflowHeadlessTerminalToPtyGrid?.bind(runtime)
    })
    seedTerminalRestoreRecordsFromSpawnResult(runtime, result)
    rememberPaneKeyForPty(result.id, paneKey)
    if (adoptTarget) {
      runtime?.windowOwnership?.bindPty(
        result.id,
        workspaceIdentityOf(adoptTarget.hostId, adoptTarget.id),
        owner.tabId
      )
    }
    registerPty({
      ptyId: result.id,
      worktreeId: args.worktreeId,
      sessionId: result.id,
      paneKey,
      pid: result.pid ?? null
    })
    const pending = pendingByPaneKey.get(paneKey)
    rendererSerializerReadiness.beginIncarnation(
      result.id,
      !pending && rendererSerializerReadiness.has(result.id)
    )
    if (pending) {
      pendingPtyIdBySerializerGeneration.set(pending.gen, result.id)
    }
    const native = result.wslDistro === null || (!result.wslDistro && process.platform !== 'win32')
    if (native && initial && ptyHookSettings(() => initial, false).awaitingHookDecision) {
      const current = () =>
        ptyHookSettings(() => args.store?.getSettings(), false).options().allowLocalHook
      void restorePluginFolders(result.id, initial, result.launchAgent)
        .then(async (files) => {
          if (pluginInstallPending || !pluginAgents.some((a) => files?.[a] && current()?.(a))) {
            return
          }
          pluginInstallPending = true
          await new Promise<void>((resolve) => setImmediate(resolve))
          // A pane discovered after this pass reads the map needs its own pass.
          pluginInstallPending = false
          const agents = pluginAgents.filter((a) => current()?.(a))
          if (agents.length) {
            await installManagedAgentHooks(args.store?.getSettings(), {
              agents,
              shouldContinue: (a) => current()?.(a) === true
            })
          }
        })
        .catch(() => {})
    }
    return {
      result: response,
      outcome: { kind: 'adopted' as const, result: response },
      owner: { ...owner, ...(terminalHandle ? { handle: terminalHandle } : {}) },
      materialized: true as const
    }
  } finally {
    runtime?.cancelPendingPtyRegistration?.(owner.ptyId, incarnationId, claim)
  }
}
