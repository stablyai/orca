import { getPresentStringFlag } from '../arguments/flags'
import { printHookWarning } from './worktree-removal-warnings'
import { getRepoIdFromWorktreeId } from '../../shared/worktree/id'
import { parseExecutionHostId } from '../../shared/execution-host/execution-host'
import { WORKTREE_ARCHIVE_HOOK_PIN_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  ARCHIVE_HOOK_UNDECIDED_CODE,
  type ArchiveHookApproval,
  type ArchiveHookApprovalQuery,
  type ArchiveHookChoice,
  type ArchiveHookReport
} from '../../shared/worktree/removal/archive-hook-decision'

export function getArchiveHookChoice(flags: Map<string, string | boolean>): ArchiveHookChoice {
  const archive = getPresentStringFlag(flags, 'archive')
  if (archive !== undefined && archive !== 'run' && archive !== 'skip' && archive !== 'inherit') {
    throw new RuntimeClientError('invalid_argument', '--archive must be one of: run, skip, inherit')
  }
  const runHooks = flags.get('run-hooks') === true
  if (runHooks && archive !== undefined && archive !== 'run') {
    throw new RuntimeClientError(
      'invalid_argument',
      'Choose either --run-hooks or --archive skip|inherit, not both.'
    )
  }
  const choice = runHooks ? 'run' : (archive ?? 'inherit')
  if (choice === 'skip' && flags.get('allow-failed-archive-hook') === true) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--allow-failed-archive-hook waives a FAILED archive hook, but --archive skip runs no hook. Drop one of them.'
    )
  }
  return choice
}

export type ArchiveHookRequest = {
  runHooks: boolean
  approvedArchiveHash?: string
  report: Omit<ArchiveHookReport, 'ran'>
}

/** Inherit asks the desktop what its Delete would do without prompting, then pins an approved version. */
export async function resolveArchiveHookRequest(
  client: RuntimeClient,
  choice: ArchiveHookChoice,
  target: () => Promise<ArchiveHookApprovalQuery>
): Promise<ArchiveHookRequest> {
  if (choice !== 'inherit') {
    return { runHooks: choice === 'run', report: { decision: choice, reason: 'requested' } }
  }
  let approval: ArchiveHookApproval
  const request = await target()
  try {
    approval = (await client.call<ArchiveHookApproval>('worktree.archiveHookApproval', request))
      .result
  } catch (error) {
    // An older host can't say, yet its own Delete may run the hook and refuse on failure: don't guess.
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      if (await hasNoArchiveHook(client, request)) {
        return { runHooks: false, report: { decision: 'run', reason: 'approved' } }
      }
      throw new RuntimeClientError(
        ARCHIVE_HOOK_UNDECIDED_CODE,
        "This Orca host is older and can't tell whether the archive hook is approved. Nothing was deleted. Update Orca there, or pass --archive run to run the hook, or --archive skip to delete without it."
      )
    }
    throw error
  }
  if (approval.decision === 'run') {
    return {
      runHooks: true,
      ...(approval.approvedArchiveHash
        ? { approvedArchiveHash: approval.approvedArchiveHash }
        : {}),
      report: { decision: 'run', reason: 'approved' }
    }
  }
  if (approval.decision === 'no-hook') {
    return { runHooks: false, report: { decision: 'run', reason: 'approved' } }
  }
  if (approval.decision === 'needs-approval' && !client.remoteSelected) {
    return { runHooks: false, report: { decision: 'skip', reason: 'not-approved' } }
  }
  throw new RuntimeClientError(
    ARCHIVE_HOOK_UNDECIDED_CODE,
    client.remoteSelected
      ? "This workspace's archive hook may need approval, and Orca can't check hook approvals on a remote host yet. Nothing was deleted. Pass --archive run to run the hook, or --archive skip to delete without it."
      : "Orca couldn't tell whether this workspace's archive hook is approved: the Orca app that holds hook approvals isn't reachable from this host, or the hook couldn't be read. Nothing was deleted. Pass --archive run to run the hook, or --archive skip to delete without it."
  )
}

/** An older host's repo has no archive script at all, so deleting skips nothing its own Delete would run. */
async function hasNoArchiveHook(
  client: RuntimeClient,
  request: ArchiveHookApprovalQuery
): Promise<boolean> {
  if (!('worktreeId' in request)) {
    return false
  }
  try {
    const { hooks, hasHooksFile, source } = (
      await client.call<{
        hooks: { scripts?: { archive?: string } } | null
        hasHooksFile?: boolean
        source?: 'orca.yaml' | 'legacy' | null
      }>('repo.hooks', {
        repo: `id:${getRepoIdFromWorktreeId(request.worktreeId)}`
      })
    ).result
    return hooks === null
      ? hasHooksFile === false &&
          source === null &&
          parseExecutionHostId(request.hostId)?.kind === 'local'
      : !hooks.scripts?.archive?.trim()
  } catch {
    return false
  }
}

export function archiveHookReport(
  request: ArchiveHookRequest,
  result: { archiveHookRan?: boolean | null }
): ArchiveHookReport {
  return { ...request.report, ran: result.archiveHookRan ?? null }
}

export function printArchiveHookWarning(report: ArchiveHookReport, json: boolean): void {
  if (json) {
    return
  }
  if (report.reason === 'not-approved') {
    console.error(
      "warning: The archive hook did not run: this version of the repository's orca.yaml script hasn't been approved in Orca. Pass --archive run to run it."
    )
  } else if (report.reason === 'older-host') {
    console.error(
      "warning: No Archive script ran: this Orca host is older and can't run a folder workspace's Archive script. Update Orca there to run it."
    )
  }
}

const LEGACY_ARCHIVE_SKIP_WARNING_PREFIX = 'orca.yaml archive hook skipped '

/** The host's own skip warning predates --archive and repeats the CLI's with an outdated flag. */
export function printRemovalHookWarnings(
  result: Parameters<typeof printHookWarning>[0],
  report: ArchiveHookReport,
  json: boolean
): void {
  printArchiveHookWarning(report, json)
  const suppressLegacySkipWarning =
    report.decision === 'skip' &&
    typeof result.warning === 'string' &&
    result.warning.startsWith(LEGACY_ARCHIVE_SKIP_WARNING_PREFIX)
  printHookWarning(suppressLegacySkipWarning ? { ...result, warning: undefined } : result, json)
}

export function formatArchiveHookLine(report: ArchiveHookReport): string {
  if (report.ran === true) {
    return 'archiveHook: ran'
  }
  if (report.decision === 'skip') {
    return `archiveHook: skipped (${report.reason})`
  }
  return report.ran === false ? 'archiveHook: none ran' : 'archiveHook: outcome unknown'
}

// Checked on the status the call dispatches to: a host restarted into an older build would drop the pin.
export function assertArchiveHookPinSupported(capabilities: readonly string[] | undefined): void {
  if (!capabilities?.includes(WORKTREE_ARCHIVE_HOOK_PIN_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      ARCHIVE_HOOK_UNDECIDED_CODE,
      "This Orca host can't check the approved archive hook. Nothing was deleted. Update Orca there, or pass --archive run or --archive skip."
    )
  }
}

/** Request selection for a mutation carrying approvedArchiveHash. */
export function requireArchiveHookPin<T>(params: T): { paramsForStatus: (raw: unknown) => T } {
  return {
    paramsForStatus: (raw) => {
      const capabilities =
        raw !== null &&
        typeof raw === 'object' &&
        'capabilities' in raw &&
        Array.isArray(raw.capabilities) &&
        raw.capabilities.every((item): item is string => typeof item === 'string')
          ? raw.capabilities
          : undefined
      assertArchiveHookPinSupported(capabilities)
      return params
    }
  }
}
