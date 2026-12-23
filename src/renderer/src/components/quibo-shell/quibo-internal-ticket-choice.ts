import type { Translate } from '@/i18n/use-translate'
import type { QuiboOrgSnapshot } from '../../../../shared/quibo/control-room-types'
import { STANDING_ROLES, type QuiboStandingRole } from '../../../../shared/quibo/standing-roles'
import type { QuiboSessionsReading } from './quibo-computer-sessions'
import type { QuiboStandingSession } from './quibo-standing-sessions'

/** The organisation's standing agents, and the computers whose agents are not known. */
export type QuiboStandingAgentsReading = {
  standing: readonly Pick<QuiboStandingSession, 'role'>[]
  readings: readonly QuiboSessionsReading[]
}

export type QuiboInternalTicketChoice = {
  /** Who a ticket can be for; each role once. */
  roles: readonly QuiboStandingRole[]
  /** Why nobody can be chosen, or why someone may be missing. */
  note: string | null
}

/** Who an internal ticket can be for here. */
export function internalTicketChoice(
  snapshot: Pick<QuiboOrgSnapshot, 'internalTickets' | 'org'>,
  { standing, readings }: QuiboStandingAgentsReading,
  t: Translate
): QuiboInternalTicketChoice {
  if (!snapshot.internalTickets) {
    return {
      roles: [],
      note: t(
        'quibo.shell.tasks.internalNeedsUpdate',
        'Internal tickets need a newer version of the Quibo Engine on the computer that runs this organisation.'
      )
    }
  }
  const roles = STANDING_ROLES.filter((role) => standing.some((agent) => agent.role === role))
  const unread = readings.filter(({ state }) => state === 'offline' || state === 'unread')
  if (unread.length > 0) {
    return {
      roles,
      note: t(
        'quibo.shell.tasks.internalUnread',
        'Could not read the agents on {{computers}}, so some may be missing here.',
        { computers: unread.flatMap(({ computers }) => computers).join(', ') }
      )
    }
  }
  if (roles.length > 0) {
    return { roles, note: null }
  }
  return {
    roles,
    note:
      readings.length > 0
        ? t('quibo.shell.tasks.internalReading', 'Reading the agents of this organisation…')
        : t(
            'quibo.shell.tasks.internalNoAgents',
            'An internal ticket is for a standing agent, and {{organisation}} has no Lead, Architect or Security running here.',
            { organisation: snapshot.org.name }
          )
  }
}
