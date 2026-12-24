import { STANDING_ROLES, type QuiboStandingRole } from '../../../../shared/quibo/standing-roles'
import type { QuiboSessionTab } from './QuiboAgentsView'
import { sourceCardId } from './quibo-pipeline-rows'

export { STANDING_ROLES, type QuiboStandingRole }

/** A standing agent of the selected organisation, running in one of its terminals. */
export type QuiboStandingSession = {
  key: string
  role: QuiboStandingRole
  /** The terminal or chat tab it runs in; the workspace may have others. */
  tabId: string
  /** The tab is a chat. */
  chat: boolean
  session: QuiboSessionTab
}

export const standingKey = (workspaceId: string, role: QuiboStandingRole): string =>
  `${role}:${workspaceId}`

/** `name` is the one given to the tab, never the title its program shows. */
export type QuiboNamedTab = {
  id: string
  name: string | null
  live: boolean
  createdAt: number
  /** A chat tab (the agent continued in chat). For it, name is the name its terminal had. */
  chat?: boolean
}

/** `Acme Robotics` as in `acme-robotics-lead`; empty when nothing of the name can be in one. */
function orgSlug(orgName: string): string {
  return orgName
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/** Only a project's own folder qualifies: a ticket's worker always gets a workspace made for it. */
// The session need not be live: a Lead continued in chat closes its terminal, and each tab
// says whether it is still there.
const mayHoldStandingAgent = (session: QuiboSessionTab): boolean =>
  session.owner === 'org' &&
  session.ownFolder &&
  session.ticketSlug === null &&
  sourceCardId(session.label) === null

/**
 * The organisation's standing agents: running tabs named `<organisation>-<role>` in the own folder of
 * one of its projects. Both the name and the folder must be the organisation's. Relaunching leaves
 * older tabs with the same name behind, so a workspace has each role once, in its newest tab.
 */
export function findStandingSessions(
  orgName: string | null,
  sessions: readonly QuiboSessionTab[],
  tabsOf: (workspaceId: string) => readonly QuiboNamedTab[]
): QuiboStandingSession[] {
  const slug = orgSlug(orgName ?? '')
  if (!slug) {
    return []
  }
  const candidates = sessions.filter(mayHoldStandingAgent)
  return STANDING_ROLES.flatMap((role) =>
    candidates.flatMap((session) => {
      const [newest] = tabsOf(session.id)
        .filter(({ name, live }) => live && name?.trim().toLowerCase() === `${slug}-${role}`)
        .toSorted((left, right) => right.createdAt - left.createdAt)
      return newest
        ? [
            {
              key: standingKey(session.id, role),
              role,
              tabId: newest.id,
              chat: newest.chat === true,
              session
            }
          ]
        : []
    })
  )
}
