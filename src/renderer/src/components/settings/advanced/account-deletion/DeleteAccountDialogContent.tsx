import type React from 'react'
import {
  BookOpen,
  Bot,
  Cloud,
  ExternalLink,
  Files,
  Folder,
  KeyRound,
  Loader2,
  LogIn,
  Mail,
  Plug,
  Smartphone,
  Users
} from 'lucide-react'
import type {
  AccountDeletionDeletesSummary,
  AccountDeletionTeamBlocker
} from '../../../../../../shared/orca-profiles/account-deletion'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { ACCOUNT_DELETION_SUPPORT_MAILTO } from './DeleteAccountErrorNotices'

export function AccountDeletionCheckingBox(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="rounded-lg border border-border bg-muted/20">
      <div className="flex items-center justify-center gap-2.5 px-4 py-7 text-[13px] text-muted-foreground">
        <Loader2 aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
        <span>{t('settings.deleteAccount.checking', 'Checking what’s tied to your account…')}</span>
      </div>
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
        <div className="flex items-start gap-3 px-3.5 py-3">
          <Mail aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-medium leading-5">
              {t(
                'settings.deleteAccount.blocker.manualTitle',
                'We can’t delete this account automatically'
              )}
            </p>
            <p className="mt-0.5 text-xs leading-[18px] text-muted-foreground">
              {t(
                'settings.deleteAccount.blocker.manualSupportDetail',
                'We’ll help you delete it by email.'
              )}
            </p>
          </div>
          <Button asChild variant="outline" size="xs" className="self-center shrink-0">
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

function SummaryItem({
  icon: Icon,
  title,
  detail
}: {
  icon: typeof Files
  title: string
  detail: string
}): React.JSX.Element {
  return (
    <div className="flex items-start gap-2 text-[13px] leading-[18px]">
      <Icon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
      <div className="min-w-0">
        <p>{title}</p>
        <p className="mt-0.5 text-xs leading-[16px] text-muted-foreground">{detail}</p>
      </div>
    </div>
  )
}

export function AccountDeletionSummaryBox({
  deletes
}: {
  deletes: AccountDeletionDeletesSummary
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="grid divide-y divide-border rounded-lg border border-border bg-muted/20 sm:grid-cols-2 sm:divide-x sm:divide-y-0">
      <div className="space-y-2 px-3.5 py-3">
        <p className="text-xs font-medium text-muted-foreground">
          {t('settings.deleteAccount.summary.deletedHeading', 'Deleted')}
        </p>
        <div className="space-y-2">
          <SummaryItem
            icon={LogIn}
            title={t('settings.deleteAccount.summary.signInTitle', 'Your Orca sign-in')}
            detail={t('settings.deleteAccount.summary.signInDetail', 'Signed out on every device')}
          />
          {deletes.sharedArtifacts > 0 ? (
            <SummaryItem
              icon={Files}
              title={t(
                'settings.deleteAccount.summary.artifactsTitle',
                '{{count}} shared artifacts',
                {
                  count: deletes.sharedArtifacts,
                  defaultValue_one: '1 shared artifact'
                }
              )}
              detail={t(
                'settings.deleteAccount.summary.artifactsDetail',
                'Their links stop working',
                {
                  count: deletes.sharedArtifacts,
                  defaultValue_one: 'Its link stops working'
                }
              )}
            />
          ) : null}
          {deletes.personalSkillsAndBots > 0 ? (
            <SummaryItem
              icon={BookOpen}
              title={t(
                'settings.deleteAccount.summary.skillsTitle',
                '{{count}} personal Skills and bots',
                {
                  count: deletes.personalSkillsAndBots,
                  defaultValue_one: '1 personal Skill or bot'
                }
              )}
              detail={t('settings.deleteAccount.summary.skillsDetail', 'Shared links stop working')}
            />
          ) : null}
          {deletes.botCloudConnections ? (
            <SummaryItem
              icon={Plug}
              title={t(
                'settings.deleteAccount.summary.botConnectionsTitle',
                'Bot cloud connections'
              )}
              detail={t(
                'settings.deleteAccount.summary.botConnectionsDetail',
                'Slack, Linear, GitHub and webhooks'
              )}
            />
          ) : null}
          {deletes.relayPairings ? (
            <SummaryItem
              icon={Smartphone}
              title={t('settings.deleteAccount.summary.relayTitle', 'Orca Mobile pairing')}
              detail={t('settings.deleteAccount.summary.relayDetail', 'Your phone disconnects')}
            />
          ) : null}
          {deletes.cloudLoginsAndSettings ? (
            <SummaryItem
              icon={Cloud}
              title={t(
                'settings.deleteAccount.summary.cloudSettingsTitle',
                'Orca Cloud logins and settings'
              )}
              detail={t(
                'settings.deleteAccount.summary.cloudSettingsDetail',
                'Stored logins and personal cloud secrets'
              )}
            />
          ) : null}
        </div>
      </div>

      <div className="space-y-2 px-3.5 py-3">
        <p className="text-xs font-medium text-muted-foreground">
          {t('settings.deleteAccount.summary.staysHeading', 'Stays')}
        </p>
        <div className="space-y-2">
          <SummaryItem
            icon={Folder}
            title={t(
              'settings.deleteAccount.summary.localFilesTitle',
              'Projects, files and settings'
            )}
            detail={t('settings.deleteAccount.summary.localFilesDetail', 'On this computer')}
          />
          <SummaryItem
            icon={Bot}
            title={t('settings.deleteAccount.summary.localBotsTitle', 'Your bots')}
            detail={t(
              'settings.deleteAccount.summary.localBotsDetail',
              'They keep running here, without cloud connections'
            )}
          />
          <SummaryItem
            icon={KeyRound}
            title={t(
              'settings.deleteAccount.summary.localAgentsTitle',
              'Agent logins on this computer'
            )}
            detail={t(
              'settings.deleteAccount.summary.localAgentsDetail',
              'Claude, Codex and others'
            )}
          />
        </div>
      </div>
    </div>
  )
}
