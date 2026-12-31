import { toWireWorkspaceId } from '../../session-tabs/person/person-workspace-target'
import {
  BROWSER_COMMAND_CACHE_MAX_BYTES,
  BROWSER_COMMAND_CACHE_MAX_BYTES_PER_PAGE
} from '../../../browser/client-hosts/commands/browser-command-cache-bytes'
import type {
  BrowserClientHostCommandEvent,
  BrowserClientHostLeaseAuthority
} from '#shared/browser/client-hosting/browser-client-host-protocol'
import type { BrowserClientAutomationResult as BrowserClientHostCommandResult } from '#shared/browser/client-hosting/browser-client-automation-protocol'

const DEFAULT_MAX_OUTSTANDING_COMMANDS = 256
const DEFAULT_MAX_OUTSTANDING_COMMANDS_PER_PAGE = 32
const DEFAULT_MAX_CACHED_RESULTS = 1_024
const DEFAULT_MAX_CACHED_RESULTS_PER_PAGE = 64
export const DEFAULT_MAX_PAGES = 256

type BrowserHostCommandResultAdmission = 'placed-page' | 'reserved-page' | 'reconciliation'

export type BrowserHostCommandInput = {
  browserPageId: string
  pageHostGeneration: number
  command: BrowserClientHostCommandEvent['command']
  resultAdmission?: BrowserHostCommandResultAdmission
  allowDetached?: boolean
}

export type BrowserHostCommandResultParams = Omit<
  BrowserClientHostCommandEvent,
  'type' | 'command'
> & {
  result: BrowserClientHostCommandResult
}

export type BrowserHostCommandResultChunkParams = Omit<
  BrowserClientHostCommandEvent,
  'type' | 'command'
> & {
  offset: number
  contentBase64: string
}

export type BrowserHostCommandRecord = {
  event: BrowserClientHostCommandEvent
  resultAdmission: BrowserHostCommandResultAdmission
  /** Queued while the host was away: nobody waits for its answer, even after a replay. */
  detached?: boolean
  result: Promise<BrowserClientHostCommandResult>
  resolve: (result: BrowserClientHostCommandResult) => void
  reject: (error: Error) => void
  settled?: BrowserClientHostCommandResult
}

export type BrowserHostCommandPageState = {
  generation: number
  nextIssueSequence: number
  nextSettlementSequence: number
  records: Map<number, BrowserHostCommandRecord>
  outstanding: number
  settledSequences: number[]
  profileSwitchPending?: boolean
  terminalCommandIssued: boolean
  activeCapacityReleased: boolean
}

export function createBrowserHostCommandPageState(generation: number): BrowserHostCommandPageState {
  return {
    generation,
    nextIssueSequence: 1,
    nextSettlementSequence: 1,
    records: new Map(),
    outstanding: 0,
    settledSequences: [],
    terminalCommandIssued: false,
    activeCapacityReleased: false
  }
}

export function assertBrowserHostCommandOrder(
  page: BrowserHostCommandPageState,
  command: BrowserClientHostCommandEvent['command'],
  resultAdmission: BrowserHostCommandResultAdmission
): void {
  const closesImportedInventory =
    command.type === 'closePage' && resultAdmission === 'reconciliation'
  if (
    page.nextIssueSequence === 1 &&
    command.type !== 'createPage' &&
    command.type !== 'reclaimPage' &&
    command.type !== 'restorePage' &&
    !closesImportedInventory
  ) {
    throw new Error('browser_host_command_create_required')
  }
  if (page.nextIssueSequence > 1) {
    if (page.terminalCommandIssued) {
      throw new Error('browser_host_command_page_terminal')
    }
    if (
      command.type === 'createPage' ||
      command.type === 'reclaimPage' ||
      command.type === 'restorePage'
    ) {
      throw new Error(
        command.type === 'createPage'
          ? 'browser_host_command_create_repeated'
          : 'browser_host_command_bootstrap_repeated'
      )
    }
  }
}

export function recordBrowserHostCommandOrder(
  page: BrowserHostCommandPageState,
  command: BrowserClientHostCommandEvent['command']
): void {
  if (command.type === 'closePage') {
    page.terminalCommandIssued = true
  }
}

export function snapshotBrowserHostPageCommand(
  command: BrowserClientHostCommandEvent['command']
): BrowserClientHostCommandEvent['command'] {
  if (command.type === 'switchProfile') {
    return Object.freeze({
      ...command,
      profile: Object.freeze({ ...command.profile })
    })
  }
  if ((command.type === 'createPage' || command.type === 'restorePage') && command.profile) {
    return Object.freeze({
      ...command,
      profile: Object.freeze({ ...command.profile })
    })
  }
  if (command.type === 'reclaimPage') {
    return Object.freeze({
      ...command,
      previousAuthority: Object.freeze({ ...command.previousAuthority })
    })
  }
  if (command.type === 'closePage') {
    return Object.freeze({
      ...command,
      targetAuthority: Object.freeze({ ...command.targetAuthority })
    })
  }
  return Object.freeze({ ...command })
}

export type BrowserHostCommandLedgerOptions = {
  authority: BrowserClientHostLeaseAuthority
  createCommandId?: (commandSequence: number) => string
  maxOutstandingCommands?: number
  maxOutstandingCommandsPerPage?: number
  maxCachedResults?: number
  maxCachedResultsPerPage?: number
  maxCachedResultBytes?: number
  maxCachedResultBytesPerPage?: number
  maxPages?: number
}

export function createBrowserHostCommandRecord(
  event: BrowserClientHostCommandEvent,
  resultAdmission: BrowserHostCommandRecord['resultAdmission']
): BrowserHostCommandRecord {
  let resolve = (_result: BrowserClientHostCommandResult): void => {}
  let reject = (_error: Error): void => {}
  const result = new Promise<BrowserClientHostCommandResult>((innerResolve, innerReject) => {
    resolve = innerResolve
    reject = innerReject
  })
  void result.catch(() => undefined)
  return { event, resultAdmission, result, resolve, reject }
}

export function sameBrowserHostCommandResult(
  first: BrowserClientHostCommandResult,
  second: BrowserClientHostCommandResult
): boolean {
  return (
    first.status === second.status &&
    (first.status === 'completed' ||
      (second.status === 'failed' && first.errorCode === second.errorCode))
  )
}

export function assertBrowserHostCommandResultAuthority(
  authority: BrowserClientHostLeaseAuthority,
  params: Omit<BrowserHostCommandResultParams, 'result'>
): void {
  if (
    params.pageCommandProtocolVersion !== authority.pageCommandProtocolVersion ||
    params.pageReconciliationProtocolVersion !== authority.pageReconciliationProtocolVersion ||
    params.authorityRuntimeId !== authority.authorityRuntimeId ||
    params.authorityEpoch !== authority.authorityEpoch ||
    params.browserHostClientId !== authority.browserHostClientId ||
    params.browserHostGeneration !== authority.browserHostGeneration
  ) {
    throw new Error('browser_host_command_result_authority_stale')
  }
}

export function positiveBrowserHostCommandLimit(
  value: number | undefined,
  fallback: number
): number {
  const resolved = value ?? fallback
  if (!Number.isInteger(resolved) || resolved < 1) {
    throw new Error('browser_host_command_limit_invalid')
  }
  return resolved
}

export function resolveBrowserHostCommandCacheLimits(options: BrowserHostCommandLedgerOptions) {
  return {
    maxResults: positiveBrowserHostCommandLimit(
      options.maxCachedResults,
      DEFAULT_MAX_CACHED_RESULTS
    ),
    maxResultsPerPage: positiveBrowserHostCommandLimit(
      options.maxCachedResultsPerPage,
      DEFAULT_MAX_CACHED_RESULTS_PER_PAGE
    ),
    maxBytes: positiveBrowserHostCommandLimit(
      options.maxCachedResultBytes,
      BROWSER_COMMAND_CACHE_MAX_BYTES
    ),
    maxBytesPerPage: positiveBrowserHostCommandLimit(
      options.maxCachedResultBytesPerPage,
      BROWSER_COMMAND_CACHE_MAX_BYTES_PER_PAGE
    )
  }
}

export function resolveBrowserHostOutstandingCommandLimits(
  options: BrowserHostCommandLedgerOptions
) {
  return {
    maxOutstandingCommands: positiveBrowserHostCommandLimit(
      options.maxOutstandingCommands,
      DEFAULT_MAX_OUTSTANDING_COMMANDS
    ),
    maxOutstandingCommandsPerPage: positiveBrowserHostCommandLimit(
      options.maxOutstandingCommandsPerPage,
      DEFAULT_MAX_OUTSTANDING_COMMANDS_PER_PAGE
    )
  }
}

/** A command as its hosting device reads it: a teammate's own workspace named as its Home, as their
 *  tab lists name it (`toWireWorkspaceId`). The one place a page's key leaves for a device. */
export function toWireBrowserHostCommand(
  command: BrowserClientHostCommandEvent['command']
): BrowserClientHostCommandEvent['command'] {
  return 'workspaceId' in command && typeof command.workspaceId === 'string'
    ? { ...command, workspaceId: toWireWorkspaceId(command.workspaceId) }
    : command
}
