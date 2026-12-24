import { randomUUID } from 'node:crypto'
import type { CommandHandler } from '../../../dispatch/dispatch'
import { getOptionalPositiveIntegerFlag, getPresentStringFlag } from '../../../arguments/flags'
import type { RuntimeClient } from '../../../runtime/client'
import { RuntimeClientError } from '../../../runtime/connection/types'
import { closeAdmittedEnvironmentStore } from '../../../../shared/remote-runtime/host-store/runtime-environment-store-execution'
import { PROCESS_SIGINT, ReleaseStuckInterrupt, type SignalSource } from './release-stuck-interrupt'
import { listStuckWorkers } from './release-stuck-listing'
import { releaseStuckCandidates } from './release-stuck-loop'
import { renderPreview, renderYesHeader, type PreviewInput } from './release-stuck-preview-text'
import { exitCodeFor, newReport, reportJson, type ReleaseStuckReport } from './release-stuck-report'
import { renderStop, renderSummary } from './release-stuck-summary-text'
import {
  refuseOtherRuntime,
  refusePlaceholderPairingCode,
  refuseUnpairedRoute,
  resolveReleaseStuckTarget
} from './release-stuck-target'

export type ReleaseStuckClient = Pick<RuntimeClient, 'call' | 'isRemote' | 'environmentSelector'>

export type ReleaseStuckDeps = {
  signals: SignalSource
  now: () => number
  newRequestId: () => string
  /** Resolves once the text is flushed, so an explicit exit cannot cut it short. */
  stdout: (text: string) => Promise<void>
  stderr: (text: string) => void
  stderrIsTTY: boolean
  closeEnvironmentStore: () => Promise<void>
  exit: (code: number) => void
  setExitCode: (code: number) => void
}

export type ReleaseStuckContext = {
  flags: ReadonlyMap<string, string | boolean>
  /** Lazy, so a refused placeholder never builds a client or connects. */
  getClient: () => ReleaseStuckClient
  json: boolean
}

const REMOTE_REQUIRES_RUN =
  'On another Orca, pass --run <run_id>: this Orca can change only the Run it coordinates there.'

export async function runReleaseStuck(
  ctx: ReleaseStuckContext,
  deps: ReleaseStuckDeps
): Promise<void> {
  const report = newReport(ctx.flags.get('yes') !== true)
  const started = deps.now()
  const interrupt = new ReleaseStuckInterrupt(deps.signals)
  try {
    await execute(ctx, deps, report, interrupt)
    // Ctrl-C wins the exit code even when its in-flight release answered (or refused) within the grace.
    if (interrupt.interrupted) {
      report.stoppedBy = 'interrupted'
    }
  } catch (error) {
    // From validation on, every failure lands in this one report; nothing escapes to a second document.
    report.error = {
      code: error instanceof RuntimeClientError ? error.code : 'unexpected_error',
      message:
        error instanceof RuntimeClientError && error.code === 'invalid_argument'
          ? error.message
          : 'The command stopped on an unexpected error.'
    }
    report.stoppedBy ??= report.phase === 'validation' ? 'invalid_argument' : null
  } finally {
    interrupt.dispose()
  }
  report.elapsedMs = deps.now() - started
  await emit(ctx, deps, report)
  const code = report.error && !report.stoppedBy ? 1 : exitCodeFor(report)
  if (code === 130) {
    // An abandoned RPC can hold the event loop for its full timer; clean up, then leave.
    await deps.closeEnvironmentStore()
    deps.exit(130)
    return
  }
  deps.setExitCode(code)
}

async function execute(
  ctx: ReleaseStuckContext,
  deps: ReleaseStuckDeps,
  report: ReleaseStuckReport,
  interrupt: ReleaseStuckInterrupt
): Promise<void> {
  const flags = new Map(ctx.flags)
  report.limit = getOptionalPositiveIntegerFlag(flags, 'limit')
  // An empty --run (an unset shell variable) must not widen the scope to every Run.
  report.run = getPresentStringFlag(flags, 'run')
  // A bare --expect-runtime would otherwise disable the pin it names.
  getPresentStringFlag(flags, 'expect-runtime')
  const refusal = refusePlaceholderPairingCode(ctx.flags)
  if (refusal) {
    report.stoppedBy = refusal.code
    report.error = refusal
    return
  }
  const client = ctx.getClient()
  const route = {
    flags: ctx.flags,
    isRemote: client.isRemote,
    environmentSelector: client.environmentSelector
  }
  const mismatch = refuseUnpairedRoute(route)
  if (mismatch) {
    report.stoppedBy = mismatch.code
    report.error = mismatch
    return
  }
  const target = resolveReleaseStuckTarget(route)
  report.target = target
  if (target.kind !== 'local' && !report.run) {
    report.stoppedBy = 'remote_requires_run'
    report.error = { code: 'remote_requires_run', message: REMOTE_REQUIRES_RUN }
    return
  }
  report.phase = 'listing'
  const listing = await listStuckWorkers(client, report.run, interrupt)
  if (listing.kind === 'interrupted') {
    report.stoppedBy = 'interrupted'
    return
  }
  if (listing.kind === 'failed') {
    report.stoppedBy = 'listing_incomplete'
    report.error = { code: listing.code, message: listing.message }
    return
  }
  if (target.kind === 'pairing') {
    target.runtimeId = listing.runtimeId ?? undefined
  }
  const otherRuntime = refuseOtherRuntime(ctx.flags, listing.runtimeId)
  if (otherRuntime) {
    report.stoppedBy = otherRuntime.code
    report.error = otherRuntime
    return
  }
  report.plan = listing.plan
  report.fallback = listing.fallback
  if (report.dryRun || listing.plan.candidates.length === 0) {
    report.phase = 'done'
    return
  }
  report.phase = 'releasing'
  if (!ctx.json) {
    await deps.stdout(`${renderYesHeader(previewInput(report))}\n\n`)
  }
  await releaseStuckCandidates(report, {
    client,
    interrupt,
    now: deps.now,
    newRequestId: deps.newRequestId,
    progress: deps.stderrIsTTY && !ctx.json ? (line) => deps.stderr(`${line}\n`) : null
  })
  if (report.stoppedBy !== 'interrupted') {
    report.phase = 'done'
  }
}

function previewInput(report: ReleaseStuckReport): PreviewInput {
  return {
    plan: report.plan!,
    target: report.target!,
    run: report.run,
    limit: report.limit,
    fallback: report.fallback
  }
}

async function emit(
  ctx: ReleaseStuckContext,
  deps: ReleaseStuckDeps,
  report: ReleaseStuckReport
): Promise<void> {
  if (ctx.json) {
    await deps.stdout(`${JSON.stringify(reportJson(report), null, 2)}\n`)
    return
  }
  if (
    report.phase === 'validation' ||
    (report.phase === 'listing' && report.stoppedBy !== 'interrupted')
  ) {
    if (report.error) {
      deps.stderr(`${report.error.message}\n`)
    }
    if (report.phase === 'listing') {
      deps.stderr('Nothing was released.\n')
    }
    return
  }
  if (report.phase === 'listing') {
    await deps.stdout('Stopped before releasing anything.\n')
    return
  }
  if (report.dryRun || (report.plan?.candidates.length ?? 0) === 0) {
    await deps.stdout(`${renderPreview(previewInput(report))}\n`)
    return
  }
  if (report.error) {
    deps.stderr(`${report.error.message}\n`)
  }
  const lines = [renderSummary(report, report.target!), ...renderStop(report, report.target!)]
  await deps.stdout(`${lines.join('\n')}\n`)
}

function writeStdout(text: string): Promise<void> {
  return new Promise((resolve) => {
    process.stdout.write(text, () => resolve())
  })
}

export const ORCHESTRATION_WORKER_RELEASE_STUCK_HANDLER: Record<string, CommandHandler> = {
  'orchestration worker-release-stuck': async (ctx) =>
    runReleaseStuck(
      { flags: ctx.flags, getClient: () => ctx.client, json: ctx.json },
      {
        signals: PROCESS_SIGINT,
        now: () => performance.now(),
        newRequestId: randomUUID,
        stdout: writeStdout,
        stderr: (text) => process.stderr.write(text),
        stderrIsTTY: process.stderr.isTTY === true,
        closeEnvironmentStore: closeAdmittedEnvironmentStore,
        exit: (code) => process.exit(code),
        setExitCode: (code) => {
          process.exitCode = code
        }
      }
    )
}
