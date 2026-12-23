import { engineTicketSlug } from '../../../../packages/quibo/src/workers/worker-list'
import {
  maybeSameRemote,
  placeWorker,
  remoteKey,
  type OrgProject
} from '../../../../packages/quibo/src/workers/worker-org'
import type { QuiboCloudSessionStatus } from '../../../../shared/quibo/cloud-session'
import type { QuiboOrgSnapshot } from '../../../../shared/quibo/control-room-types'
import { sourceCardId } from './quibo-pipeline-rows'

/** `unknown` when nothing settles it: such an agent stays listed, but as nobody's. */
export type QuiboAgentOwner = 'org' | 'other' | 'unknown'

/** What one computer's engine said about one organisation. */
export type QuiboOrgReading = { computerId: string; snapshot: QuiboOrgSnapshot }

/** What is known about where an agent works. */
export type QuiboAgentWork = {
  id: string
  computerId: string
  /** Null when that computer's engine cannot mean the same path. */
  path: string | null
  remoteUrl: string | null
  /** A fork may be known by its upstream only, so another remote does not rule an app out. */
  remoteIsUpstream?: boolean
  ticketId: string | null
  /** Engine ticket slug, unique across organisations. */
  ticketSlug: string | null
}

export type QuiboOwnerSources = {
  /** The selected organisation, as each computer in scope reported it. */
  ours: readonly QuiboOrgReading[]
  /** Those computers' other organisations, as far as they could be read. */
  others: readonly QuiboOrgReading[]
  /** Titles of the selected organisation's source cards. */
  cardTitles: readonly string[]
  /** The one organisation of each computer that has just one. */
  onlyOrgByComputer: ReadonlyMap<string, string>
}

/** Engine card ids (T-5) repeat across organisations; ids of source cards do not. */
export const isEngineCardId = (id: string): boolean => /^T-\d+$/i.test(id)

const NO_TICKETS: ReadonlySet<string> = new Set()

/** A merged or closed pull request ends the session; an unread one (`unknown`) does not. */
export const isFinishedCloudSession = (status: QuiboCloudSessionStatus): boolean =>
  status === 'merged' || status === 'closed'

function placeInApps(
  work: QuiboAgentWork,
  readings: readonly QuiboOrgReading[]
): ReturnType<typeof placeWorker> {
  const projects = readings.flatMap(({ computerId, snapshot }) =>
    snapshot.projects.map(({ name, repo }): OrgProject => ({
      // A path means that folder on its own computer only. Without one, the name keeps the app listed.
      repo: (computerId === work.computerId && repo?.path) || name,
      folder: null,
      remoteUrl: repo?.remote ? `https://${repo.remote}` : null
    }))
  )
  const key = remoteKey(work.remoteUrl ?? '')
  // An SSH alias counts as the server it may stand for, as on the Apps screen.
  const same = projects.find(({ remoteUrl }) => {
    const projectKey = remoteKey(remoteUrl ?? '')
    return key && projectKey && maybeSameRemote(key, projectKey)
  })?.remoteUrl
  const remote = same ?? (work.remoteIsUpstream ? null : work.remoteUrl)
  return placeWorker({ paneId: work.id, cwd: work.path }, null, {
    ticketIds: NO_TICKETS,
    projects,
    remotes: new Map(remote ? [[work.id, remote]] : [])
  })
}

function readClaim(
  work: QuiboAgentWork,
  readings: readonly QuiboOrgReading[],
  cardTitles: readonly string[]
) {
  const tickets = readings.flatMap(({ snapshot }) => snapshot.tickets)
  const id = work.ticketId?.trim().toUpperCase()
  return {
    place: placeInApps(work, readings),
    slug: work.ticketSlug !== null && tickets.some((t) => engineTicketSlug(t) === work.ticketSlug),
    // Every engine has a T-5, so only a source card's id names an organisation.
    ticket:
      Boolean(id && !isEngineCardId(id)) &&
      [...tickets.map(({ title }) => title), ...cardTitles].some(
        (title) => sourceCardId(title) === id
      )
  }
}

/** Whose agent it is. Another organisation has it only when that one's own data says so. */
export function agentOwner(
  work: QuiboAgentWork,
  orgName: string,
  { ours, others, cardTitles, onlyOrgByComputer }: QuiboOwnerSources
): QuiboAgentOwner {
  const our = readClaim(work, ours, cardTitles)
  const byName = Map.groupBy(others, ({ snapshot }) => snapshot.org.name)
  const their = [...byName].map(([name, readings]) => ({ name, ...readClaim(work, readings, []) }))
  if (our.slug) {
    return 'org'
  }
  if (their.some(({ slug }) => slug)) {
    return 'other'
  }

  const byTicket = (rivals: typeof their): QuiboAgentOwner => {
    const theirs = rivals.some(({ ticket }) => ticket)
    return our.ticket === theirs ? 'unknown' : theirs ? 'other' : 'org'
  }
  const sharing = their.filter(({ place }) => place === 'org')
  if (our.place === 'org') {
    return sharing.length > 0 ? byTicket(sharing) : 'org'
  }
  if (sharing.length > 0) {
    return 'other'
  }

  const possible = their.filter(({ place }) => place !== 'other')
  const onlyOrg = onlyOrgByComputer.get(work.computerId)
  if (our.place === 'other') {
    return possible.some(({ name, ticket }) => ticket || name === onlyOrg) ? 'other' : 'unknown'
  }
  const settled = byTicket(possible)
  if (settled !== 'unknown') {
    return settled
  }
  if (onlyOrg === orgName) {
    return 'org'
  }
  return possible.some(({ name }) => name === onlyOrg) ? 'other' : 'unknown'
}
