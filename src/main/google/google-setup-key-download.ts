// The Google app key, taken as Orca's browser downloads it from an agent's setup page. The claim is
// made when the download starts, for the one run waiting on that page in that agent's workspace, and
// the bytes go to host-private staging (never the workspace) until they are imported or dropped.
import { randomUUID } from 'node:crypto'
import { readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { GOOGLE_CLIENT_FILE_MAX_BYTES } from '../../shared/google/google-client-config'
import {
  googleSetupAwaitsKey,
  googleSetupRunActive,
  isGoogleClientsPage,
  type GoogleSetupRun
} from '../../shared/google/google-setup-run'
import { physicalWorkspaceOf } from '../../shared/workspace/identity/person-workspace-key'
import { errorMessage } from '../../shared/errors/error-message'
import type { PageTextWithheldTarget } from '../browser/agent-browser/agent-browser-withheld-page-text'
import type { StandingDownloadClaimResolver } from '../browser/guest-lifecycle/manager/downloads/browser-download-claims'
import type { ClientDownloadClaimant } from '../runtime/browser/downloads/client-download-handoff'
import { parseGoogleClientFile } from './google-client-file'
import { GOOGLE_KEY_FILE_NAME } from './google-key-download-watch'

export type GoogleSetupKeyDownloadDeps = {
  runs: (view?: 'with-pending') => GoogleSetupRun[]
  saved: (botId: string) => Promise<GoogleSetupRun | null>
  /** The workspace an agent's browser pages belong to. */
  botWorkspace: (botId: string) => string | null
  /** Call beginImport once, just before saving this host's Google app. */
  importKey: (text: string, beginImport: () => boolean, run: GoogleSetupRun) => Promise<boolean>
  keyArrived: (run: GoogleSetupRun) => Promise<unknown>
  keyRefused: (run: GoogleSetupRun, reason: string) => Promise<unknown>
}

/** Where the person is told a claimed key download went, on every kind of page. */
const GOOGLE_SETUP_DOWNLOAD_LABEL = 'Google setup in Orca'
const DOWNLOAD_REFUSED =
  'Google setup could not accept this download. Try again from the setup tab.'

/** The bot's line when a download from its setup page isn't a key Orca can use. */
export function googleSetupKeyRefusedLine(reason: string): string {
  return `The key download didn't reach Orca: ${reason}`
}

export type GoogleSetupWithheldPageOptions = {
  botWorkspace?: (botId: string) => string | null
  workspaceOfPage?: (browserPageId: string) => string | null
  isLoaded?: () => boolean
  load?: () => Promise<unknown>
  /** True when this desktop is running a browser action for a remote host whose runs live there. */
  isRemoteHostedPage?: (browserPageId?: string) => boolean
}

/** Whether a click's effects must leave out this page's text: Google Cloud's client page in a setup's
 *  tab or workspace. The Create dialog shows the client secret until it's closed, and saving the key
 *  doesn't close it, so this holds whatever the run's state rather than until the key arrives. */
export async function googleSetupWithholdsPageText(
  runs: (scope: 'all' | 'active') => readonly GoogleSetupRun[],
  page: PageTextWithheldTarget,
  options?: GoogleSetupWithheldPageOptions
): Promise<boolean> {
  if (page.url && !isGoogleClientsPage(page.url)) {
    return false
  }
  if (page.url && options?.isRemoteHostedPage?.(page.browserPageId)) {
    return true
  }
  if (options?.load && !options.isLoaded?.()) {
    await options.load().catch(() => undefined)
    if (options.isLoaded && !options.isLoaded()) {
      return true
    }
  }
  const activeOnly = !page.url
  const list = runs(activeOnly ? 'active' : 'all')
  // If the runs file could not be read, fail closed rather than assuming no setup owns this page.
  if (options?.isLoaded && !options.isLoaded()) {
    return true
  }
  // Without a fresh URL from an out-of-process reply, fail closed while a setup run is active
  // (regardless of step status), and stop once the setup ends so later browsing is unaffected.
  if (list.length === 0) {
    return false
  }
  const workspaceId =
    page.workspaceId ??
    (page.browserPageId && !page.unverifiedPageId
      ? (options?.workspaceOfPage?.(page.browserPageId) ?? undefined)
      : undefined)
  if (page.url && !workspaceId) {
    // A setup run exists and the Clients page's workspace is unknown (e.g. a bridged --page call
    // without --worktree); fail closed in case it is an unbound or moved setup tab.
    return true
  }
  const pageWorkspace = workspaceId ? physicalWorkspaceOf(workspaceId) : undefined
  const matchesRun = (run: GoogleSetupRun): boolean => {
    if (activeOnly && !googleSetupRunActive(run)) {
      return false
    }
    if (!run.browserPageId && !pageWorkspace) {
      return false
    }
    if (page.browserPageId && run.browserPageId === page.browserPageId) {
      return true
    }
    if (page.browserPageId && !page.unverifiedPageId && !pageWorkspace) {
      return false
    }
    if (pageWorkspace && options?.botWorkspace) {
      return options.botWorkspace(run.botId) === pageWorkspace
    }
    return true
  }
  return list.some(matchesRun)
}

/** A download as it starts: which page, in which workspace, from which document. */
export type GoogleSetupKeyDownloadStart = {
  browserPageId: string
  workspaceId: string | null
  filename: string
  documentUrl: string
}

type ClaimingRun = {
  first: GoogleSetupRun
  saved: () => Promise<GoogleSetupRun | null>
}

export function couldBeGoogleSetupKey(start: GoogleSetupKeyDownloadStart): boolean {
  return GOOGLE_KEY_FILE_NAME.test(start.filename) && isGoogleClientsPage(start.documentUrl)
}

// Capture the candidates now. A later restart in the same tab must not inherit this download.
function claimingRun(
  deps: GoogleSetupKeyDownloadDeps,
  start: GoogleSetupKeyDownloadStart
): ClaimingRun | null {
  if (!couldBeGoogleSetupKey(start)) {
    return null
  }
  const onPage = deps
    .runs('with-pending')
    .filter((run) => run.browserPageId === start.browserPageId && googleSetupAwaitsKey(run))
  if (!onPage.length || onPage.some((other) => other.botId !== onPage[0].botId)) {
    return null
  }
  const [run] = onPage
  if (start.workspaceId === null || deps.botWorkspace(run.botId) !== start.workspaceId) {
    return null
  }
  const ids = onPage.map(({ id }) => id)
  // Wait for the decision that owns this download, even if it settles after the transfer.
  const saved = (): Promise<GoogleSetupRun | null> => {
    return deps
      .saved(run.botId)
      .then((candidate) =>
        candidate && candidate.browserPageId === run.browserPageId && ids.includes(candidate.id)
          ? candidate
          : null
      )
  }
  return { first: run, saved }
}

/** The downloaded key's bytes in staging: read once, then always removed. */
type KeyFile = {
  /** The text, or null when it is larger than `maxBytes`. */
  read: (maxBytes: number) => Promise<string | null>
  remove: () => Promise<void>
  beginCommit?: () => void
  canceled?: string
}

/** This host's own browser: Chromium saves the key into Orca's private `stagingDir`. */
export function googleSetupKeyDownloadClaim(
  deps: GoogleSetupKeyDownloadDeps,
  host: { stagingDir: string; workspaceOfPage: (browserPageId: string) => string | null }
): StandingDownloadClaimResolver {
  return ({ browserTabId, filename, documentUrl }) => {
    const start = {
      browserPageId: browserTabId,
      workspaceId: host.workspaceOfPage(browserTabId),
      filename,
      documentUrl
    }
    const run = claimingRun(deps, start)
    if (!run) {
      return null
    }
    // Chromium creates the folder when it saves there.
    const savePath = join(host.stagingDir, `${randomUUID()}.json`)
    const file: KeyFile = {
      read: async (maxBytes) =>
        (await stat(savePath)).size > maxBytes ? null : readFile(savePath, 'utf8'),
      remove: () => rm(savePath, { force: true })
    }
    return {
      savePath,
      label: GOOGLE_SETUP_DOWNLOAD_LABEL,
      confirm: (beginCommit) => {
        file.beginCommit = beginCommit
        return takeKey(deps, run, file)
      },
      finish: (event) => {
        if (event.status === 'completed') {
          return
        }
        file.canceled = event.error ?? `the download was ${event.status}.`
        if (!file.beginCommit) {
          void takeKey(deps, run, { reason: file.canceled, file })
        }
      }
    }
  }
}

/** A paired desktop's download, claimed when it begins; its bytes stay in this host's memory. */
export function googleSetupClientDownloadClaimant(
  deps: GoogleSetupKeyDownloadDeps
): ClientDownloadClaimant {
  return (start) => {
    const run = claimingRun(deps, start)
    if (!run) {
      return null
    }
    return {
      maxBytes: GOOGLE_CLIENT_FILE_MAX_BYTES,
      // The desktop shows where it went; the key itself is never saved in the workspace.
      label: GOOGLE_SETUP_DOWNLOAD_LABEL,
      confirmsTake: true,
      take: async (download, current, beginCommit, settled) => {
        const file: KeyFile = {
          beginCommit,
          read: async () => ('bytes' in download ? download.bytes.toString('utf8') : null),
          remove: async () => {},
          get canceled() {
            return current?.() === false ? 'the download was canceled.' : undefined
          }
        }
        const refusal = await takeKey(
          deps,
          run,
          'reason' in download ? { reason: download.reason, file } : file,
          settled
        )
        if (refusal && current) {
          throw new Error(refusal)
        }
      }
    }
  }
}

/** The key's text, or why it isn't this setup's key. */
async function readKey(
  run: GoogleSetupRun,
  file: KeyFile
): Promise<{ text: string; projectId?: string } | { reason: string }> {
  const text = await file.read(GOOGLE_CLIENT_FILE_MAX_BYTES)
  if (text === null) {
    return { reason: 'the file is too large to be a Google app key.' }
  }
  const parsed = parseGoogleClientFile(text)
  if (!parsed.ok) {
    return { reason: parsed.message }
  }
  if (parsed.projectId && run.projectId && parsed.projectId !== run.projectId) {
    return { reason: `the key is for project ${parsed.projectId}, not ${run.projectId}.` }
  }
  return { text, projectId: parsed.projectId }
}

/** Imports the key for the run that claimed it, if that run still waits for it; the staged copy is
 *  removed whatever happens, and a failed removal is reported, never hidden. */
async function takeKey(
  deps: GoogleSetupKeyDownloadDeps,
  claim: ClaimingRun,
  download: KeyFile | { reason: string; file: KeyFile },
  settled?: Promise<unknown>
): Promise<string | null> {
  const file = 'file' in download ? download.file : download
  let armed = claim.first
  let projectId = armed.projectId
  const live = (): boolean =>
    deps
      .runs()
      .some(
        (run) =>
          run.id === armed.id &&
          run.browserPageId === armed.browserPageId &&
          (!projectId || !run.projectId || run.projectId === projectId) &&
          googleSetupAwaitsKey(run)
      )
  const beginImport = (): boolean => {
    if (file.canceled || !live()) {
      return false
    }
    file.beginCommit?.()
    return true
  }
  let outcome: { ok: true } | { ok: false; reason: string } | null = null
  try {
    // Only a canceled handoff can settle before this take returns.
    const saved = settled
      ? await Promise.race([claim.saved(), settled.then(() => null)])
      : await claim.saved()
    if (!saved) {
      return DOWNLOAD_REFUSED
    }
    armed = saved
    const key = 'reason' in download ? download : await readKey(armed, file)
    projectId = armed.projectId ?? ('reason' in key ? undefined : key.projectId)
    if (!live()) {
      return DOWNLOAD_REFUSED
    }
    if ('reason' in key) {
      outcome = { ok: false, reason: key.reason }
    } else if (!file.canceled && (await deps.importKey(key.text, beginImport, armed))) {
      outcome = { ok: true }
    }
  } catch (error) {
    outcome = { ok: false, reason: errorMessage(error) }
  } finally {
    await file.remove().catch((error: unknown) => {
      console.error('[google-setup] could not delete the staged key download', error)
    })
  }
  if (!outcome && file.canceled) {
    outcome = { ok: false, reason: file.canceled }
  }
  if (outcome && live()) {
    const told = outcome.ok ? deps.keyArrived(armed) : deps.keyRefused(armed, outcome.reason)
    void told.catch((error: unknown) => {
      console.warn('[google-setup] could not report the key download', error)
    })
  }
  return outcome?.ok ? null : DOWNLOAD_REFUSED
}
