import type React from 'react'
import { ExternalLink, Loader2, Mail, Users } from 'lucide-react'
import type { AccountDeletionTeamBlocker } from '../../../../../../shared/orca-profiles/account-deletion'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { ACCOUNT_DELETION_SUPPORT_MAILTO } from './DeleteAccountErrorNotices'

export function AccountDeletionCheckingBox(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex items-center gap-2.5 rounded-lg border border-border bg-muted/20 px-3.5 py-4 text-[13px] text-muted-foreground">
      <Loader2 aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
      <span>{t('settings.deleteAccount.checking', 'Checking your account…')}</span>
    </div>
  )
}

export function AccountDeletionBlockersBox({
  teams,
  openingTeam,
  onOpenTeam
}: {
  teams: readonly AccountDeletionTeamBlocker[]
  openingTeam: boolean
  onOpenTeam: () => void
}): React.JSX.Element {
  const t = useTranslate()
  if (teams.length === 0) {
    return (
      <div className="rounded-lg border border-border bg-muted/20">
        <div className="flex items-center gap-3 px-3.5 py-3">
          <Mail aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <p className="min-w-0 flex-1 text-xs leading-[18px] text-muted-foreground">
            {t(
              'settings.deleteAccount.blocker.manualSupportDetail',
              'We’ll help you delete it by email.'
            )}
          </p>
          <Button asChild variant="outline" size="xs" className="shrink-0">
            <a href={ACCOUNT_DELETION_SUPPORT_MAILTO}>
              {t('settings.deleteAccount.blocker.emailSupport', 'Email help@stably.ai')}
            </a>
          </Button>
        </div>
      </div>
    )
  }

  const seenKeys = new Map<string, number>()
  const teamRows = teams.map((team) => {
    const baseKey = `${team.role}:${team.name ?? ''}`
    const occurrence = seenKeys.get(baseKey) ?? 0
    seenKeys.set(baseKey, occurrence + 1)
    return { team, key: `${baseKey}:${occurrence}` }
  })

  return (
    <div className="divide-y divide-border rounded-lg border border-border bg-muted/20">
      {teamRows.map(({ team, key }) => {
        const isOwner = team.role === 'owner'
        return (
          <div key={key} className="flex items-start gap-3 px-3.5 py-3">
            <Users aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-medium leading-5">
                {isOwner
                  ? team.name
                    ? t('settings.deleteAccount.blocker.ownerTitle', 'You own {{name}}', {
                        name: team.name
                      })
                    : t('settings.deleteAccount.blocker.ownerTitleGeneric', 'You own a team')
                  : team.name
                    ? t('settings.deleteAccount.blocker.memberTitle', 'You’re in {{name}}', {
                        name: team.name
                      })
                    : t('settings.deleteAccount.blocker.memberTitleGeneric', 'You’re in a team')}
              </p>
              <p className="mt-0.5 text-xs leading-[18px] text-muted-foreground">
                {isOwner
                  ? t(
                      'settings.deleteAccount.blocker.ownerDetail',
                      'Make someone else the owner and ask them to remove you, or delete the team.'
                    )
                  : team.name
                    ? t(
                        'settings.deleteAccount.blocker.memberDetail',
                        'Ask an admin at {{name}} to remove you from the team, then delete your account.',
                        { name: team.name }
                      )
                    : t(
                        'settings.deleteAccount.blocker.memberDetailGeneric',
                        'Ask a team admin to remove you from the team, then delete your account.'
                      )}
              </p>
            </div>
            {isOwner ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="self-center shrink-0"
                disabled={openingTeam}
                onClick={onOpenTeam}
              >
                {t('settings.deleteAccount.blocker.openTeam', 'Open team')}
                <ExternalLink aria-hidden="true" />
              </Button>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}
