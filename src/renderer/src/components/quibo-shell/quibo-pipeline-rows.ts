import { engineTicketSlug } from '../../../../packages/quibo/src/workers/worker-list'
import type { QuiboCloudSession } from '../../../../shared/quibo/cloud-session'
import type {
  QuiboAgentClaim,
  QuiboOrgSnapshot,
  QuiboTicketFacts
} from '../../../../shared/quibo/control-room-types'
import { claimWaits } from '../../../../shared/quibo/waiting-agents'
import type { HostedReviewInfo } from '../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { Worktree } from '../../../../shared/worktree/types'
import { checkedHttpsUrl } from './quibo-https-url'
import {
  COLUMNS,
  pipelineEntry,
  type PipelineEntry,
  type PipelinePullRequestFacts
} from './quibo-pipeline-plugin'
import { sessionTicketSlug } from './quibo-session-ticket'
import { ticketSourceUrl, ticketSpec, type QuiboTicketTarget } from './quibo-ticket-links'
import { waitsForLaunch } from './quibo-held-ticket'
import type { QuiboMachineOverview } from './quibo-shell-types'
import type { QuiboCloudSessionsByComputer } from './use-quibo-cloud-sessions'
import type { QuiboSourcedTicket } from './quibo-work-items'

/** The parts of a hosted review this view shows; a linked review may have only its number yet. */
export type QuiboPipelineReview = Pick<HostedReviewInfo, 'number'> &
  Partial<Pick<HostedReviewInfo, 'provider' | 'url' | 'state' | 'status' | 'reviewDecision'>>

export type QuiboPipelineWorkspace = Pick<
  Worktree,
  'id' | 'path' | 'branch' | 'lastActivityAt' | 'linkedWorkItem'
>

export type QuiboPipelineRow = PipelineEntry & {
  key: string
  ticketId: string
  computerName: string | null
  cancelled: boolean
  /** Nobody has pressed Launch yet. */
  held: boolean
  /** Its agent holds the ticket and waits for a person. */
  waiting: boolean
  /** Where the ticket's known agents ran; empty when none is known. */
  places: readonly ('local' | 'cloud')[]
  prState: 'open' | 'draft' | 'closed' | 'merged' | null
  prUrl: string | null
  checksUrl: string | null
  branch: string | null
  branchUrl: string | null
  sourceUrl: string | null
  specUrl: string | null
  previewUrl: string | null
  workspaceId: string | null
  cloudSession: QuiboCloudSession | null
  createdAt: string | null
  /** The agent that holds the ticket now. */
  run: QuiboPipelineRun | null
}

export type QuiboPipelineRun = {
  role: string | null
  machineName: string
  place: 'local' | 'cloud' | null
  startedAt: string | null
}

const GITHUB_PR = /^(https:\/\/github\.com\/[\w.-]+\/[\w.-]+)\/pull\/\d+$/
const CI = { success: 'passing', failure: 'failing', pending: 'pending', neutral: null } as const
const REVIEW = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes',
  REVIEW_REQUIRED: 'pending'
} as const
const CLOUD_PR_STATE = {
  draft: 'draft',
  open: 'open',
  merged: 'merged',
  closed: 'closed',
  branch: null,
  unknown: null
} as const

/** The newest open workspace of each engine ticket, by the ticket slug in its folder or branch. */
export function workspacesByTicketSlug<T extends QuiboPipelineWorkspace>(
  workspaces: readonly T[]
): Map<string, T> {
  const bySlug = new Map<string, T>()
  for (const workspace of workspaces) {
    const slug = sessionTicketSlug(workspace)
    const current = slug && bySlug.get(slug)
    if (slug && (!current || workspace.lastActivityAt > current.lastActivityAt)) {
      bySlug.set(slug, workspace)
    }
  }
  return bySlug
}

/**
 * The newest cloud session of each ticket id. An engine card id (T-5) repeats across organisations,
 * so it counts only from a computer whose one organisation is this one.
 */
export function cloudSessionsByTicketId(
  sessions: QuiboCloudSessionsByComputer,
  fleet: readonly QuiboMachineOverview[],
  orgName: string
): Map<string, QuiboCloudSession> {
  const byTicket = new Map<string, QuiboCloudSession>()
  for (const { computer, orgs } of fleet) {
    const onlyThisOrg = orgs.length === 1 && orgs[0].name === orgName
    for (const session of sessions[computer.id] ?? []) {
      const id = session.ticket?.trim().toUpperCase()
      if (!id || (/^T-\d+$/.test(id) && !onlyThisOrg)) {
        continue
      }
      const current = byTicket.get(id)
      if (!current || session.recordedAt > current.recordedAt) {
        byTicket.set(id, session)
      }
    }
  }
  return byTicket
}

/** The id of the source card, which leads the title when the ticket came from one (`Q-447: …`). */
export function sourceCardId(title: string): string | null {
  const id = /^\s*([A-Za-z][A-Za-z0-9]*-\d+)\b/.exec(title)?.[1].toUpperCase() ?? null
  return id && !/^T-\d+$/.test(id) ? id : null
}

function claimPlace(
  snapshot: QuiboOrgSnapshot | null,
  claim: QuiboAgentClaim | undefined
): 'local' | 'cloud' | null {
  const kind = claim && snapshot?.machines.find(({ id }) => id === claim.machineId)?.kind
  return kind ? (kind === 'cloud' ? 'cloud' : 'local') : null
}

function reviewFacts(review: QuiboPipelineReview): PipelinePullRequestFacts {
  return {
    prs: [{ number: review.number, url: review.url }],
    ci: review.status ? CI[review.status] : null,
    review: review.reviewDecision ? REVIEW[review.reviewDecision] : null,
    merged: review.state === 'merged'
  }
}

/** What the engine recorded about the ticket's pull request; null when it knows of none. */
function engineFacts(facts: QuiboTicketFacts): PipelinePullRequestFacts | null {
  return facts.prNumber === null
    ? null
    : {
        prs: [{ number: facts.prNumber, url: facts.prUrl ?? undefined }],
        ci: facts.ciState,
        review: null,
        merged: facts.prState === 'merged'
      }
}

function cloudFacts(session: QuiboCloudSession): PipelinePullRequestFacts | null {
  return session.prNumber === null
    ? null
    : {
        prs: [{ number: session.prNumber, repo: session.repo ?? undefined }],
        ci: null,
        review: null,
        merged: session.status === 'merged'
      }
}

const encodedPath = (path: string): string => path.split('/').map(encodeURIComponent).join('/')

/** A file is on the branch while that lives, and on the default branch (HEAD) after. */
function specLink(
  spec: QuiboTicketTarget | null,
  repoUrl: string | null,
  branch: string | null
): string | null {
  if (!spec || 'url' in spec) {
    return spec && checkedHttpsUrl(spec.url)
  }
  return repoUrl
    ? checkedHttpsUrl(`${repoUrl}/blob/${encodedPath(branch ?? 'HEAD')}/${encodedPath(spec.file)}`)
    : null
}

export type QuiboPipelineSources = {
  tickets: readonly QuiboSourcedTicket[]
  /** The snapshot that listed the ticket, which also holds its claim. */
  snapshotOf: (ticket: QuiboSourcedTicket) => QuiboOrgSnapshot | null
  workspaces: ReadonlyMap<string, QuiboPipelineWorkspace>
  reviews: ReadonlyMap<string, QuiboPipelineReview>
  cloudSessions: ReadonlyMap<string, QuiboCloudSession>
}

function buildRow(
  ticket: QuiboSourcedTicket,
  { snapshotOf, workspaces, reviews, cloudSessions }: QuiboPipelineSources
): QuiboPipelineRow | null {
  const workspace = workspaces.get(engineTicketSlug(ticket)) ?? null
  const review = (workspace && reviews.get(workspace.id)) ?? null
  const cardId = sourceCardId(ticket.title)
  const cloudSession =
    (cardId ? cloudSessions.get(cardId) : null) ??
    cloudSessions.get(ticket.cardId.toUpperCase()) ??
    null

  // The workspace's own review is the freshest; the engine's facts outlive the workspace.
  const facts = ticket.facts ?? null
  const fromEngine = !review && facts ? engineFacts(facts) : null
  const fromCloud = !review && !fromEngine && cloudSession ? cloudFacts(cloudSession) : null
  const entry = pipelineEntry(ticket, review ? reviewFacts(review) : (fromEngine ?? fromCloud))
  if (!entry) {
    return null
  }

  const snapshot = snapshotOf(ticket)
  const claim = snapshot?.claims.find(({ ticketId }) => ticketId === ticket.id)
  const claimed = claimPlace(snapshot, claim)
  const places = (['local', 'cloud'] as const).filter((place) =>
    place === 'local'
      ? claimed === 'local' || workspace !== null
      : claimed === 'cloud' || cloudSession !== null
  )

  const prUrl = checkedHttpsUrl(entry.card.pr?.href)
  const prRepoUrl = GITHUB_PR.exec(prUrl ?? '')?.[1] ?? null
  const showsCloudBranch = !review && !workspace && !fromEngine && Boolean(cloudSession?.branch)
  const branch =
    (showsCloudBranch ? cloudSession?.branch : workspace?.branch.replace(/^refs\/heads\//, '')) ||
    facts?.branch ||
    null
  // GitHub confirmed a cloud session's branch; a local one is known to be pushed only once it has a PR.
  const repoUrl =
    prRepoUrl ??
    (showsCloudBranch && cloudSession?.repo ? `https://github.com/${cloudSession.repo}` : null)
  const prState = review
    ? (review.state ?? null)
    : fromEngine && facts
      ? facts.prState
      : fromCloud && cloudSession
        ? CLOUD_PR_STATE[cloudSession.status]
        : null
  // A merged or closed PR's branch is often deleted, so its link may lead nowhere.
  const branchLives = prState !== 'merged' && prState !== 'closed'

  const ciRunUrl = fromEngine ? checkedHttpsUrl(facts?.ciUrl) : null

  return {
    ...entry,
    key: ticket.key,
    ticketId: ticket.id,
    computerName: ticket.source?.computerName ?? null,
    cancelled: ticket.status === 'cancelled',
    held: waitsForLaunch(ticket),
    waiting: claim !== undefined && claimWaits(ticket.status),
    places,
    prState,
    prUrl,
    checksUrl: entry.card.ci ? (ciRunUrl ?? (prRepoUrl ? `${prUrl}/checks` : null)) : null,
    branch,
    branchUrl:
      branch && repoUrl && branchLives
        ? checkedHttpsUrl(`${repoUrl}/tree/${encodedPath(branch)}`)
        : null,
    sourceUrl:
      (workspace?.linkedWorkItem?.type === 'issue'
        ? checkedHttpsUrl(workspace.linkedWorkItem.url)
        : null) ??
      checkedHttpsUrl(facts?.sourceUrl) ??
      ticketSourceUrl(ticket.body),
    specUrl: specLink(ticketSpec(ticket.body), repoUrl, branchLives ? branch : null),
    // The engine's preview is of its own pull request, which the workspace's may have replaced.
    previewUrl:
      branchLives && (!review || review.number === facts?.prNumber)
        ? checkedHttpsUrl(facts?.previewUrl)
        : null,
    workspaceId: workspace?.id ?? null,
    cloudSession,
    createdAt: ticket.createdAt ?? null,
    run: claim
      ? {
          role: claim.role,
          machineName: claim.machineName,
          place: claimed,
          // The app fills in its own sync time when the engine sends none.
          startedAt: claim.claimedAt === snapshot?.syncedAt ? null : claim.claimedAt
        }
      : null
  }
}

/** One row per ticket, in the plugin's column order. `unknown` counts tickets it has no column for. */
export function buildPipelineRows(sources: QuiboPipelineSources): {
  rows: QuiboPipelineRow[]
  unknown: number
} {
  const all = sources.tickets.map((ticket) => buildRow(ticket, sources))
  const known = all.filter((row) => row !== null)
  return {
    rows: COLUMNS.flatMap((_, phase) => known.filter((row) => row.phase === phase)),
    unknown: all.length - known.length
  }
}
