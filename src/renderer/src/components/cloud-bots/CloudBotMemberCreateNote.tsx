// What a team member sees in New bot with Orca Cloud picked: creating a cloud bot is a team owner's
// or admin's (the connector answers `admins_only`), so the fields never show and Create stays off.
// Naming the admins gives the member someone to ask instead of a form that can only fail.
import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import type { OrcaOrgMember } from '../../../../shared/orca-profiles/orca-profiles'
import { useOrgRoster } from '../billing/team/use-org-roster'

const NAMED_ADMINS = 3

/** Up to `NAMED_ADMINS` owner and admin names, owners first; empty while the roster is unknown. */
export function teamAdminNames(members: readonly OrcaOrgMember[]): string[] {
  const rank = (member: OrcaOrgMember) => (member.role.toLowerCase() === 'owner' ? 0 : 1)
  return members
    .filter((member) => ['owner', 'admin'].includes(member.role.toLowerCase()))
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, NAMED_ADMINS)
    .map((member) => member.displayName?.trim() || member.email)
}

export function CloudBotMemberCreateNote(): React.JSX.Element {
  const t = useTranslate()
  const orgId = useAppStore((s) => s.orcaProfileAuthStatus?.cloud?.activeOrgId ?? null)
  const roster = useOrgRoster(orgId)
  const names = roster.result?.status === 'ok' ? teamAdminNames(roster.result.roster.members) : []
  return (
    <div className="space-y-1 rounded-md border border-border px-3 py-2 text-xs">
      <p className="font-medium text-foreground">
        {t('cloudBots.new.adminsOnlyTitle', 'Team owners and admins create Orca Cloud bots')}
      </p>
      <p className="text-muted-foreground">
        {names.length > 0
          ? t(
              'cloudBots.new.adminsOnlyNamed',
              'Ask {{names}} to set this bot up. Once it exists, its Sharing decides who can ask it and follow its runs.',
              { names: names.join(', ') }
            )
          : t(
              'cloudBots.new.adminsOnly',
              'Ask a team admin to set this bot up. Once it exists, its Sharing decides who can ask it and follow its runs.'
            )}
      </p>
    </div>
  )
}
