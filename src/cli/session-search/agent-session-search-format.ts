import { aiVaultAgentLabel } from '#shared/ai-vault/contracts/ai-vault-types'
import type {
  AiVaultSearchHit,
  AiVaultSearchRequest,
  AiVaultSearchResponse,
  AiVaultSearchStatus
} from '#shared/ai-vault/search/ai-vault-search-types'
import { aiVaultResumeUsesOldFolder } from '#shared/ai-vault/resume/ai-vault-moved-folder'
import { aiVaultSessionLogFilePath } from '#shared/ai-vault/session-display/ai-vault-session-log-resource'
import { terminalSafeLine } from '#shared/terminal/output/terminal-safe-text'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { resolveInvokedCliCommand } from '../orchestration/recovery/runtime-compatibility'

type SessionSearchResults = Extract<AiVaultSearchResponse, { kind: 'results' }>
/** Malformed cursors are a caller mistake and leave through the CLI error channel. */
type PrintableSessionSearchResponse = Exclude<AiVaultSearchResponse, { kind: 'malformed-cursor' }>

function oneLine(value: string): string {
  return terminalSafeLine(value).trim()
}

function formatHit(hit: AiVaultSearchHit): string {
  const host = oneLine(hit.executionHostId ?? '')
  const header = [
    aiVaultAgentLabel(hit.agent),
    oneLine(hit.updatedAt ?? '') || 'unknown time',
    oneLine(hit.title) || '(untitled)',
    ...(host ? [`host=${host}`] : [])
  ].join('  ')
  const evidence = hit.evidence
    ? `    ${hit.evidence.role}: ${oneLine(hit.evidence.snippet)}`
    : '    no text evidence for this match'
  // Both are withheld for paired callers by the contract, so their absence is not a failure.
  const resume = hit.resumeCommand
    ? [`    resume: ${oneLine(hit.resumeCommand)}`]
    : hit.movedTo !== undefined
      ? [
          `    no resume command: this chat's folder ${oneLine(hit.cwd ?? '')} may have moved to a Windows drive`
        ]
      : []
  const { filePath } = hit.source
  // Some agents index a metadata file, so name the transcript beside it when there is one.
  const source = filePath
    ? [
        `    source: ${oneLine(aiVaultSessionLogFilePath({ agent: hit.agent, filePath }) ?? filePath)}`
      ]
    : []
  return [header, evidence, ...resume, ...source].join('\n')
}

function formatTruncation(truncated: SessionSearchResults['truncated']): string[] {
  return [
    ...(truncated.candidates
      ? ['ranking saw only the first batch of candidate sessions, so a better match may be missing']
      : []),
    ...(truncated.query ? ['query was cut'] : []),
    ...(truncated.freshness
      ? ['freshness wait timed out; these results come from the index as it stood']
      : []),
    ...(truncated.snippets > 0
      ? [
          truncated.snippets === 1
            ? '1 snippet was shortened'
            : `${truncated.snippets} snippets were shortened`
        ]
      : [])
  ]
}

function formatDebug(debug: SessionSearchResults['debug']): string[] {
  if (!debug) {
    return []
  }
  return [
    '',
    'debug:',
    `  route: ${debug.route}`,
    ...(debug.repairedTerms
      ? [`  repairedTerms: ${debug.repairedTerms.map((term) => oneLine(term)).join(' ')}`]
      : []),
    `  plannerScope: ${debug.plannerReport.scope}`
  ]
}

function formatUnavailable(
  reason: 'disabled' | 'not-ready' | 'no-service' | 'scope-unknown' | 'unsupported-agent'
): string {
  if (reason === 'disabled') {
    return 'Session search is off on this host.'
  }
  if (reason === 'unsupported-agent') {
    return 'This host does not support history search for the selected agent. Update Orca on that host or select another agent.'
  }
  // Only hand-built requests can select an unknown identity; the CLI scopes by path.
  if (reason === 'scope-unknown') {
    return 'This host does not know the workspace or project that search was scoped to.'
  }
  if (reason === 'not-ready') {
    return 'Session search is not ready on this host yet. Try again once its index has started.'
  }
  return [
    'This host runs no session search service.',
    'An Orca host older than session search answers the same way; update it and try again.'
  ].join('\n')
}

/** The search as invoked: a cursor is bound to its query, filters and host. */
type SessionSearchInvocation = {
  request: AiVaultSearchRequest
  serverFlag?: string
}

function formatQueryArgument(query: string): string {
  // The parser treats a separate `-h` as help. Quote joined arguments whole because
  // PowerShell can split a bare `--query=package.json` at the dot.
  return query === '-h' || query.startsWith('--')
    ? quoteCliCommandArgument(`--query=${query}`)
    : `--query ${quoteCliCommandArgument(query)}`
}

function formatNextPageCommand(invocation: SessionSearchInvocation, cursor: string): string {
  const { request, serverFlag } = invocation
  const filters = request.filters ?? {}
  return [
    resolveInvokedCliCommand(),
    'search',
    formatQueryArgument(request.query),
    ...(request.scope ? [`--scope ${request.scope}`] : []),
    ...(request.limit === undefined ? [] : [`--limit ${request.limit}`]),
    ...(filters.sort ? [`--sort ${filters.sort}`] : []),
    ...(filters.since ? [`--since ${quoteCliCommandArgument(filters.since)}`] : []),
    ...(filters.agents ?? []).map((agent) => `--agent ${agent}`),
    ...(filters.scopePaths ?? []).map((path) => `--path ${quoteCliCommandArgument(path)}`),
    ...(serverFlag === undefined ? [] : [serverFlag]),
    `--cursor ${quoteCliCommandArgument(cursor)}`
  ].join(' ')
}

function formatResults(
  response: SessionSearchResults,
  invocation: SessionSearchInvocation
): string {
  const body =
    response.hits.length === 0 ? ['No sessions match this query.'] : response.hits.map(formatHit)
  const cursor = oneLine(response.page.cursor ?? '')
  const footer = [
    `${response.hits.length} ${response.hits.length === 1 ? 'result' : 'results'} on this page, ${Math.round(response.durationMs)} ms.`,
    ...(response.page.hasMore && cursor
      ? [`Next page: ${formatNextPageCommand(invocation, cursor)}`]
      : response.page.hasMore
        ? ['more pages exist, but this host issued no cursor for them']
        : []),
    ...formatTruncation(response.truncated)
  ]
  return [...body, '', ...footer, ...formatDebug(response.debug)].join('\n')
}

/** Leaves only a resume command that runs in the workspace, never in the folder it moved out of. */
export function withoutOldFolderCommands<T extends AiVaultSearchResponse>(response: T): T {
  return response.kind === 'results'
    ? { ...response, hits: response.hits.map(withoutOldFolderCommand) }
    : response
}

function withoutOldFolderCommand(hit: AiVaultSearchHit): AiVaultSearchHit {
  if (hit.movedTo === undefined) {
    return hit
  }
  const { resumeCommand: _oldFolderCommand, ...rest } = hit
  const resumeCommand = aiVaultResumeUsesOldFolder(hit) ? undefined : hit.movedTo?.resumeCommand
  return resumeCommand ? { ...rest, resumeCommand } : rest
}

export function formatSessionSearchResponse(
  response: PrintableSessionSearchResponse,
  invocation: SessionSearchInvocation
): string {
  if (response.kind === 'unavailable') {
    return formatUnavailable(response.reason)
  }
  if (response.kind === 'stale-cursor') {
    return [
      'The index moved on since that page, so the cursor no longer names a place in it.',
      'Re-run the same search without --cursor to start again from page 1.'
    ].join('\n')
  }
  return formatResults(response, invocation)
}

function formatEpochMs(value: number | null): string {
  return value === null ? 'never' : new Date(value).toISOString()
}

export function formatSessionSearchStatus(status: AiVaultSearchStatus): string {
  return [
    `enabled: ${status.enabled}`,
    `phase: ${status.phase}`,
    `filesIndexed: ${status.filesIndexed}`,
    `filesDue: ${status.filesDue}`,
    `filesFailed: ${status.filesFailed}`,
    `lastReconcileAt: ${formatEpochMs(status.lastReconcileAt)}`,
    `lastSweepCompletedAt: ${formatEpochMs(status.lastSweepCompletedAt)}`,
    `generation: ${status.generation}`,
    `degradedRoots: ${status.degradedRoots.length}`,
    // A paired host withholds the root itself and sends the count with a fixed reason.
    ...status.degradedRoots.map(
      (root) => `  ${root.root ? oneLine(root.root) : '(withheld)'}: ${oneLine(root.reason)}`
    )
  ].join('\n')
}
