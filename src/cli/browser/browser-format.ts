import { readBrowserActionEffects } from '#shared/browser/automation/browser-action-effects'
import { formatBrowserPasskeyRequest } from '#shared/browser/prompts/browser-passkey-request'
import { writeCliScreenshotTempFile } from '../screenshots/cli-screenshot-temp-file'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { formatBrowserAnnotationsAsMarkdown } from '#shared/browser/annotations/browser-annotation-output'
import type {
  BrowserActionEffects,
  BrowserAuthNotice,
  BrowserPasskeyRequest,
  BrowserProfileListResult,
  BrowserPdfResult,
  BrowserScreenshotResult,
  BrowserSnapshotResult,
  BrowserTabAnnotationsResult,
  BrowserTabCurrentResult,
  BrowserTabListResult,
  BrowserTabProfileCloneResult,
  BrowserTabProfileShowResult,
  BrowserTabShowResult
} from '#shared/browser/runtime/runtime-browser-contracts'

export function formatSnapshot(result: BrowserSnapshotResult): string {
  // Older runtimes leave url and title unset.
  const location = [result.title, result.url].filter(Boolean).join(' — ')
  const statusLine = formatHttpAuthStatusLine(result.httpStatus, result.authNotice)
  const header = [
    `page: ${result.browserPageId}`,
    ...(location ? [location] : []),
    ...(statusLine ? [statusLine] : []),
    ...(result.passkeyRequest ? [formatPasskeyRequest(result.passkeyRequest)] : [])
  ].join('\n')
  const body = formatSnapshotBody(result.snapshot)
  const fallback = result.domFallback ? `\n\n${result.domFallback}` : ''
  return `${header}\n${body}${fallback}`
}

function formatAuthProfile(notice: BrowserAuthNotice): string {
  const label = notice.profileLabel || notice.profileId
  const imported = notice.importedFrom ? `, imported from ${notice.importedFrom}` : ''
  return `profile "${label}"${imported}`
}

function formatHttpAuthStatusLine(
  httpStatus: number | undefined,
  authNotice: BrowserAuthNotice | undefined
): string | undefined {
  if (authNotice) {
    const profile = formatAuthProfile(authNotice)
    const code = authNotice.httpStatus ?? httpStatus
    if (authNotice.kind === 'not-found-sign-in-prompt') {
      return code !== undefined
        ? `status: ${code} (page prompts to sign in; ${profile})`
        : `auth: page prompts to sign in (${profile})`
    }
    if (authNotice.kind === 'http-auth-error') {
      const reason = code === 403 ? 'access denied' : 'authentication required'
      return code !== undefined
        ? `status: ${code} (${reason}; ${profile})`
        : `auth: ${reason} (${profile})`
    }
    return `auth: sign-in page (${profile})`
  }
  if (httpStatus !== undefined && httpStatus >= 400) {
    return `status: ${httpStatus}`
  }
  return undefined
}

function formatPasskeyRequest({ origin }: BrowserPasskeyRequest): string {
  return formatBrowserPasskeyRequest(origin, 'dialog dismiss')
}

function formatSnapshotBody(snapshot: BrowserSnapshotResult['snapshot']): string {
  if (typeof snapshot === 'string') {
    return snapshot
  }
  if (snapshot.kind === 'full') {
    return `revision ${snapshot.revision} (whole tree)\n${snapshot.tree}`
  }
  if (snapshot.kind === 'unchanged') {
    return `revision ${snapshot.revision}: no change since revision ${snapshot.baseRevision}`
  }
  const change = snapshot.treeChange
  const summary = `revision ${snapshot.revision}: changes to revision ${snapshot.baseRevision}`
  if (!change) {
    return `${summary}; the tree lines are the same`
  }
  // 1-based so agents can count lines in the tree they already have.
  const first = change.startLine + 1
  const range =
    change.deleteCount === 1 ? `line ${first}` : `lines ${first}-${first + change.deleteCount - 1}`
  if (change.deleteCount === 0) {
    return [`${summary}; insert before line ${first}:`, ...change.lines].join('\n')
  }
  if (change.lines.length === 0) {
    return `${summary}; delete ${range}`
  }
  return [`${summary}; replace ${range} with:`, ...change.lines].join('\n')
}

type SavedBrowserScreenshot = Omit<BrowserScreenshotResult, 'data'> & {
  path?: string
  expiresAt?: string
}

const BROWSER_SCREENSHOT_TEMP_DIR = {
  envVar: 'ORCA_BROWSER_SCREENSHOT_TMPDIR',
  dirName: 'orca-browser-screenshots'
}

// Base64 is unreadable to an agent and the host's disk may be another machine, so save it here.
export function saveBrowserScreenshot(
  response: RuntimeRpcSuccess<BrowserScreenshotResult>
): RuntimeRpcSuccess<SavedBrowserScreenshot> {
  const { data, ...result } = response.result
  if (!data) {
    return { ...response, result }
  }
  const saved = writeCliScreenshotTempFile(
    BROWSER_SCREENSHOT_TEMP_DIR,
    response.id,
    data,
    result.format === 'jpeg' ? 'jpg' : 'png'
  )
  return { ...response, result: { ...result, ...saved } }
}

type SavedBrowserPdf = Omit<BrowserPdfResult, 'data'> & {
  path: string
  expiresAt: string
}

export function saveBrowserPdf(
  response: RuntimeRpcSuccess<BrowserPdfResult>
): RuntimeRpcSuccess<SavedBrowserPdf> {
  const { data, omittedFrames } = response.result
  const saved = writeCliScreenshotTempFile(BROWSER_SCREENSHOT_TEMP_DIR, response.id, data, 'pdf')
  return {
    ...response,
    result: {
      ...saved,
      ...(typeof omittedFrames === 'number' && Number.isInteger(omittedFrames) && omittedFrames > 0
        ? { omittedFrames }
        : {})
    }
  }
}

export function formatPdf(result: SavedBrowserPdf): string {
  const line = `PDF saved to ${result.path}`
  const omitted = result.omittedFrames
  if (!omitted || omitted <= 0) {
    return line
  }
  const noun = omitted === 1 ? 'frame' : 'frames'
  const pronoun = omitted === 1 ? 'it' : 'them'
  return `${line}\nWarning: omitted ${omitted} cross-site embedded ${noun} from the PDF (use full-screenshot or open the ${noun} directly to capture ${pronoun}).`
}

export function formatScreenshot(result: SavedBrowserScreenshot): string {
  if (result.changed === false) {
    return 'Screenshot unchanged since the last --if-changed capture; nothing saved'
  }
  const legend = (result.annotations ?? []).map(
    (a) => `[${a.number}] @${a.ref} ${a.role}${a.name?.trim() ? ` "${a.name.trim()}"` : ''}`
  )
  return [`Screenshot saved to ${result.path} (${result.format})`, ...legend].join('\n')
}

export function formatTabList(
  result: BrowserTabListResult,
  options: { showProfile: boolean; scopedToWorktree: boolean }
): string {
  if (result.tabs.length === 0) {
    return options.scopedToWorktree
      ? 'No browser tabs open in the selected worktree. Use --worktree all to list every worktree.'
      : 'No browser tabs open.'
  }
  return result.tabs
    .map((t) => {
      const marker = t.active ? '* ' : '  '
      const profile = options.showProfile ? `  [${t.profileLabel ?? t.profileId ?? 'Unknown'}]` : ''
      const popup = t.openerBrowserPageId ? `  (popup opened by ${t.openerBrowserPageId})` : ''
      const unloaded = t.loaded === false ? '  (not loaded)' : ''
      const status =
        t.httpStatus !== undefined && t.httpStatus >= 400 ? `  [HTTP ${t.httpStatus}]` : ''
      const owner = tabOwnerLabels(t)
        .map((label) => `  (${label})`)
        .join('')
      return `${marker}[${t.index}] ${t.browserPageId}  ${t.title} — ${t.url}${profile}${popup}${unloaded}${status}${owner}`
    })
    .join('\n')
}

function tabOwnerLabels(tab: BrowserTabListResult['tabs'][number]): string[] {
  return [
    ...(tab.openedBy === 'you' ? ['opened by you'] : []),
    ...(tab.openedBy === 'agent' ? ['opened by another agent'] : []),
    ...(tab.userCurrent ? ["the user's current tab"] : [])
  ]
}

export function formatBrowserProfileList(result: BrowserProfileListResult): string {
  if (result.profiles.length === 0) {
    return 'No browser profiles found.'
  }
  const hasExplicitDefault = result.defaultProfileId !== undefined
  const defaultProfileId = result.defaultProfileId ?? 'default'
  return result.profiles
    .map((profile) => {
      const isDefault = hasExplicitDefault
        ? profile.id === defaultProfileId
        : profile.scope === 'default'
      const marker = isDefault ? '* ' : '  '
      const source = profile.source?.browserFamily ?? 'none'
      return `${marker}${profile.id}  ${profile.label}  ${profile.scope}  source:${source}`
    })
    .join('\n')
}

export function formatTabShow(result: BrowserTabShowResult | BrowserTabCurrentResult): string {
  const tab = result.tab
  return [
    `page: ${tab.browserPageId}`,
    `title: ${tab.title}`,
    `url: ${tab.url}`,
    ...(tab.httpStatus !== undefined && tab.httpStatus >= 400 ? [`status: ${tab.httpStatus}`] : []),
    `active: ${tab.active}`,
    `worktree: ${tab.worktreeId ?? 'unknown'}`,
    `profile: ${tab.profileLabel ?? tab.profileId ?? 'unknown'}`,
    ...(tab.openerBrowserPageId ? [`popup opened by: ${tab.openerBrowserPageId}`] : []),
    ...tabOwnerLabels(tab)
  ].join('\n')
}

// The same text the tab's Copy button gives, so an agent reads what the user would send.
export function formatTabAnnotations(result: BrowserTabAnnotationsResult): string {
  return result.annotations.length > 0
    ? formatBrowserAnnotationsAsMarkdown(result.annotations)
    : `No unsent notes on tab ${result.tab.browserPageId}`
}

export function formatTabProfileShow(result: BrowserTabProfileShowResult): string {
  return [
    `page: ${result.browserPageId}`,
    `worktree: ${result.worktreeId ?? 'unknown'}`,
    `profileId: ${result.profileId ?? 'default'}`,
    `profile: ${result.profileLabel ?? result.profileId ?? 'default'}`
  ].join('\n')
}

export function formatTabProfileClone(result: BrowserTabProfileCloneResult): string {
  return `Cloned ${result.sourceBrowserPageId} to ${result.browserPageId} (${result.profileLabel ?? result.profileId ?? 'default'})`
}

/** What an agent's page action caused, as lines after the action's own; empty when the runtime reported nothing. */
export function formatBrowserActionEffects(result: unknown): string {
  const effects = readBrowserActionEffects(result)
  if (!effects) {
    return ''
  }
  const lines: string[] = []
  if (effects.url !== undefined) {
    lines.push(`Now at ${effects.url} — ${effects.title ?? ''}`)
  } else if (effects.title !== undefined) {
    lines.push(`Title is now ${effects.title}`)
  }
  if (effects.loadError) {
    lines.push(`Load failed: ${effects.loadError}`)
  }
  const statusLine = formatHttpAuthStatusLine(effects.httpStatus, effects.authNotice)
  if (statusLine) {
    lines.push(statusLine)
  }
  for (const tab of effects.newTabs ?? []) {
    lines.push(
      tab.browserPageId
        ? `Opened tab ${tab.browserPageId}: ${tab.url}`
        : `Opening a new tab: ${tab.url} (not ready yet; find it with \`tab list\`)`
    )
  }
  for (const popup of effects.popups ?? []) {
    lines.push(
      popup.action === 'blocked'
        ? `Blocked a popup to ${popup.origin}`
        : popup.action === 'opened-external'
          ? `Opened ${popup.origin} in the system browser`
          : `Opened a popup window at ${popup.origin}`
    )
  }
  for (const download of effects.downloads ?? []) {
    lines.push(`Download started: ${download.filename} (from ${download.origin})`)
  }
  for (const error of effects.consoleErrors ?? []) {
    lines.push(`Console error: ${error}`)
  }
  if (effects.passkeyRequest) {
    lines.push(formatPasskeyRequest(effects.passkeyRequest))
  }
  if (effects.blockedPrint) {
    lines.push(
      `${effects.blockedPrint.origin} tried to open the system print dialog, which Orca blocked so it wouldn't take over the user's screen. To save the page as a PDF, run \`pdf\`.`
    )
  }
  lines.push(...pageLines(effects))
  if (!effects.settled && !effects.loading) {
    lines.push('The page was still changing when this was read.')
  }
  return lines.length > 0 ? `\n${lines.join('\n')}` : ''
}

/** What the page looks like after the action. */
function pageLines({ loading, page }: BrowserActionEffects): string[] {
  if (loading) {
    return ['Still loading; run `wait --load load`, then `snapshot`.']
  }
  if (page === undefined) {
    return ["Couldn't read the page; run `snapshot`."]
  }
  if (page === 'unchanged') {
    return ['(no changes)']
  }
  if (!page) {
    return []
  }
  const lines = [page.full ? 'Page:' : 'Page changes:', ...page.lines.map((line) => `  ${line}`)]
  if (!page.full && page.removedLines > 0) {
    lines.push(`  (${page.removedLines} ${page.removedLines === 1 ? 'line' : 'lines'} removed)`)
  }
  if (page.truncated) {
    lines.push('  … run `snapshot` for the rest')
  }
  return lines
}

/** Servers name the pages a paired desktop renders, which this host's setting never reaches. */
export function withClientHostedPagesNote(text: string, result: unknown): string {
  const note =
    result && typeof result === 'object' && 'clientHostedPagesNote' in result
      ? result.clientHostedPagesNote
      : undefined
  return typeof note === 'string' && note ? `${text}\n${note}` : text
}
