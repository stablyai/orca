import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { RuntimePtyController } from '../../../runtime/terminal/lifecycle/runtime-pty-controller-contract'
import type { RuntimePtySpawnState } from '../runtime/spawn-state'
import type { PreparedCodexResumeHome } from './codex-resume'

export type RuntimeCodexRestartEntry = {
  resumeOnSelectedAccount: boolean
  prepared?: PreparedCodexResumeHome | null
}
const pendingRuntimeCodexAccountRestarts = new Map<string, RuntimeCodexRestartEntry>()
const runtimeWindowsFallbackSpawns = new WeakSet<RuntimePtySpawnState>()
export function armRuntimeCodexAccountRestart(
  paneKey: string,
  entry: RuntimeCodexRestartEntry
): () => void {
  pendingRuntimeCodexAccountRestarts.set(paneKey, entry)
  return () => {
    if (pendingRuntimeCodexAccountRestarts.get(paneKey) === entry) {
      pendingRuntimeCodexAccountRestarts.delete(paneKey)
    }
  }
}

/** Windows keeps the old account: moving its shared history needs the writer-lock proof. */
export const canMoveReplacementCodexAccount = (): boolean => process.platform !== 'win32'
export const takeRuntimeCodexAccountRestart = (paneKey: string | undefined) => {
  const entry = paneKey ? pendingRuntimeCodexAccountRestarts.get(paneKey) : undefined
  if (entry && paneKey) {
    pendingRuntimeCodexAccountRestarts.delete(paneKey)
  }
  return entry
}
export const markRuntimeWindowsFallbackSpawn = (ctx: RuntimePtySpawnState): void =>
  void runtimeWindowsFallbackSpawns.add(ctx)
export const takeRuntimeWindowsFallbackSpawn = (ctx: RuntimePtySpawnState): boolean =>
  runtimeWindowsFallbackSpawns.delete(ctx)

export async function stopAgentPaneWithOptionalCodexAccountPrep<Refusal extends string>(args: {
  ptyController: RuntimePtyController
  useCodexAccountPrep: boolean
  intentionalPtyStops: {
    mark: (
      ptyId: string,
      reason: 'replaced-resume' | 'replaced',
      inc: string | null
    ) => (s: boolean) => void
  }
  pty: { ptyId: string; worktreeId: string; incarnationId?: string | null }
  tabId: string
  leafId: string
  paneKey: string
  providerSession: AgentProviderSessionMetadata | null
  command: string | undefined
  launchEnv?: NodeJS.ProcessEnv
  checkBeforeStop: () => Refusal | null
}) {
  const { ptyController, pty, tabId, leafId, paneKey, providerSession, checkBeforeStop } = args
  let preStopRefusal: Refusal | null = null
  let stopAttempted = false
  let stopped = false
  let releasePaneCreate: (() => void) | undefined
  let releaseCodexRestart: (() => void) | undefined
  const release = () => {
    releaseCodexRestart?.()
    releasePaneCreate?.()
  }
  const fail = (refusal: Refusal | 'busy' | 'stop_failed' | 'create_failed') => ({
    ok: false as const,
    refusal,
    stopped,
    release
  })
  const okResult = (keptOldAccount?: boolean) => ({
    ok: true as const,
    stopped: true as const,
    ...(keptOldAccount && { keptOldAccount: true as const }),
    release
  })
  const runStop = async () => {
    const refusal = checkBeforeStop()
    if (refusal) {
      preStopRefusal = refusal
      return false
    }
    releasePaneCreate = ptyController.claimStablePaneCreate?.({
      worktreeId: pty.worktreeId,
      connectionId: null,
      tabId,
      leafId
    })
    const settleStop = args.intentionalPtyStops.mark(
      pty.ptyId,
      providerSession ? 'replaced-resume' : 'replaced',
      pty.incarnationId ?? null
    )
    stopAttempted = true
    try {
      stopped = (await ptyController.stopAndWait?.(pty.ptyId)) === true
    } finally {
      settleStop(stopped)
    }
    return stopped
  }
  const initialRefusal = checkBeforeStop()
  if (initialRefusal) {
    return fail(initialRefusal)
  }
  const prepare = args.useCodexAccountPrep ? ptyController.prepareCodexAccountRestart : undefined
  if (!prepare || !providerSession) {
    try {
      return (await runStop()) ? okResult() : fail(preStopRefusal ?? 'stop_failed')
    } catch (error) {
      release()
      throw error
    }
  }
  try {
    const prepared = await prepare({
      paneKey,
      replacesPtyId: pty.ptyId,
      resumeProviderSession: providerSession,
      command: args.command,
      launchEnv: args.launchEnv,
      beforeStop: () => {
        const refusal = checkBeforeStop()
        if (refusal) {
          preStopRefusal = refusal
          throw new Error(refusal)
        }
      },
      stop: async () => {
        if (!(await runStop())) {
          throw new Error(preStopRefusal ?? 'stop_failed')
        }
      },
      hasStopResult: () => stopped
    })
    releaseCodexRestart = prepared.release
    return stopped ? okResult(prepared.keptOldAccount) : fail(preStopRefusal ?? 'stop_failed')
  } catch {
    return fail(
      stopped ? 'create_failed' : (preStopRefusal ?? (stopAttempted ? 'stop_failed' : 'busy'))
    )
  }
}
