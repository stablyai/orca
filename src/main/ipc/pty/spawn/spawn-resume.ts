import type { PtySpawnOperationState, PtySpawnExecutionFacts } from './spawn-operation-state'
import { CodexSessionResumeOwnershipError } from '../../../../shared/agent-session/lifecycle/codex-session-resume-ownership'
import type { AgentSessionOwnerBinding } from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { prepareCodexSessionClaimAdoption } from '../../../codex/history/resume/codex-session-claim-adoption'
import {
  agentSessionOwners,
  reconcileAgentSessionOwnerListings
} from '../pane/agent-session-owners'
import {
  captureSavedResumeCleanup,
  chooseSavedResumeFreshLaunch,
  resumeSpawnRefusal,
  type ResumeSpawnAdmission,
  type ResumeSpawnRefusal
} from '../host-env/saved-resume-admission'

function codexResumeInspection(ctx: PtySpawnOperationState, facts: PtySpawnExecutionFacts) {
  const { args } = ctx
  const identity = ctx.spawnOptions.codexSessionIdentity
  const providerSession = args.resumeProviderSession
  if (
    !identity ||
    args.launchAgent !== 'codex' ||
    !providerSession ||
    ctx.expectedWslDistro !== null ||
    args.connectionId
  ) {
    return null
  }
  return async (adoptingOwner?: AgentSessionOwnerBinding) =>
    ctx.deps.runtime
      ? await ctx.deps.runtime.inspectCodexSessionResume({
          codexHome: identity.codexHome,
          providerSession,
          ownPaneKey: facts.paneKey ?? undefined,
          freshLaunch: true,
          ...(adoptingOwner ? { adoptingOwner } : {})
        })
      : ({ kind: 'blocked', reason: 'unknown' } as const)
}

export async function prepareRecoveredCodexPtyResume(
  ctx: PtySpawnOperationState,
  facts: PtySpawnExecutionFacts
): Promise<void> {
  const inspect = codexResumeInspection(ctx, facts)
  if (!ctx.args.agentSessionEnsure || !inspect) {
    return
  }
  await prepareCodexSessionClaimAdoption({
    registry: agentSessionOwners,
    ...ctx.args.agentSessionEnsure,
    inspect,
    reconcile: reconcileAgentSessionOwnerListings
  })
}

/** Capture the acquired pane's source once; only the physical-fresh branch judges its launch. */
export async function prepareSavedPtyResume(
  ctx: PtySpawnOperationState,
  facts: PtySpawnExecutionFacts
) {
  const args = ctx.args
  args.launchConfig = facts.launchConfig
  const captured: ResumeSpawnAdmission | null =
    args.resumeOrigin === 'saved' && args.launchAgent && args.resumeProviderSession
      ? {
          verdict: 'admitted',
          refused: { agent: args.launchAgent, providerSession: args.resumeProviderSession }
        }
      : null
  await captureSavedResumeCleanup(
    ctx.deps.runtime,
    ctx.deps.store,
    facts.savedResumePaneKey ?? null,
    captured,
    args.worktreeId
  )
  return async (inherited?: ResumeSpawnRefusal): Promise<void> => {
    ctx.spawnOptions.env = { ...ctx.spawnOptions.env }
    ctx.resumeAdmission =
      inherited ??
      (await chooseSavedResumeFreshLaunch(
        ctx.deps.runtime,
        args,
        ctx.expectedWslDistro,
        ctx.spawnOptions
      ))
    if (captured && ctx.resumeAdmission) {
      ctx.resumeAdmission = {
        ...ctx.resumeAdmission,
        refused: captured.refused,
        sourceRecord: captured.sourceRecord
      }
    }
    if (resumeSpawnRefusal(ctx.resumeAdmission)) {
      ctx.validateCodexResumeDispatch = undefined
      facts.suppressRefusedLaunch?.()
      return
    }
    const inspect = codexResumeInspection(ctx, facts)
    if (inspect) {
      const ownership = await inspect()
      if (ownership.kind !== 'ready') {
        throw new CodexSessionResumeOwnershipError(ownership)
      }
    }
  }
}
