import { SessionNotFoundError } from '../../../daemon/protocol/daemon-errors'
import type { PtySpawnOperationState, PtySpawnExecutionFacts } from './spawn-operation-state'
import {
  admitColdRestoreReattach,
  captureSavedResumeCleanup,
  chooseSavedResumeFreshLaunch,
  resumeSpawnRefusal,
  savedResumeRecord,
  type ResumeSpawnAdmission,
  type ResumeSpawnRefusal
} from '../host-env/saved-resume-admission'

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
    const choose = () =>
      chooseSavedResumeFreshLaunch(ctx.deps.runtime, args, ctx.expectedWslDistro, ctx.spawnOptions)
    ctx.resumeAdmission = inherited ?? (await choose())
    if (ctx.resumeAdmission?.verdict === 'admitted' && facts.waitForSavedResumeMemory) {
      await facts.waitForSavedResumeMemory()
      ctx.resumeAdmission = await choose()
    }
    if (captured && ctx.resumeAdmission) {
      ctx.resumeAdmission = {
        ...ctx.resumeAdmission,
        refused: captured.refused,
        sourceRecord: captured.sourceRecord
      }
    }
    if (resumeSpawnRefusal(ctx.resumeAdmission)) {
      facts.suppressRefusedLaunch?.()
    }
  }
}

/** A renderer restore with a named PTY might still have a live owner after main restarted. */
export async function attachBeforeSavedResumeMemory(
  ctx: PtySpawnOperationState,
  facts: PtySpawnExecutionFacts,
  validateDispatch: () => void
) {
  const { sessionId, resumeOrigin, launchAgent, resumeProviderSession } = ctx.args
  if (
    !facts.waitForSavedResumeMemory ||
    !sessionId ||
    resumeOrigin !== 'saved' ||
    !launchAgent ||
    !resumeProviderSession
  ) {
    return null
  }
  validateDispatch()
  try {
    const { cols, rows } = ctx.spawnOptions
    return await ctx.provider.spawn({ cols, rows, sessionId, attachOnly: true })
  } catch (error) {
    if (!(error instanceof SessionNotFoundError)) {
      throw error
    }
    return null
  }
}

/** A renderer can also discover its recipe only after a new shell returns recovered history. */
export async function prepareColdRestoreResume(
  ctx: PtySpawnOperationState,
  facts: PtySpawnExecutionFacts
) {
  const runtime = ctx.deps.runtime
  const paneKey = facts.savedResumePaneKey ?? null
  const judge = () =>
    admitColdRestoreReattach(
      runtime,
      ctx.result,
      { paneKey, saved: savedResumeRecord(ctx.deps.store, paneKey) },
      ctx.expectedWslDistro
    )
  const candidate = await judge()
  let admission: ResumeSpawnAdmission | null = candidate
  if (
    candidate?.verdict === 'admitted' &&
    ctx.spawnOptions.commandDelivery === 'renderer' &&
    facts.waitForSavedResumeMemory
  ) {
    try {
      await facts.waitForSavedResumeMemory()
      admission = await judge()
    } catch {
      // The shell already exists. Suppress the paste and preserve the saved recipe for a retry.
      admission = { refused: candidate.refused, verdict: 'unverifiable' }
    }
  }
  await captureSavedResumeCleanup(runtime, ctx.deps.store, paneKey, admission, ctx.args.worktreeId)
  return admission
}
