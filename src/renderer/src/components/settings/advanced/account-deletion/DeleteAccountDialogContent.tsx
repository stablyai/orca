import type React from 'react'
import {
  AlertCircle,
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
import { Trans } from 'react-i18next'
import type {
  AccountDeletionDeletesSummary,
  AccountDeletionTeamBlocker
} from '../../../../../../shared/orca-profiles/account-deletion'
import { Button } from '@/components/ui/button'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'

export const ACCOUNT_DELETION_SUPPORT_EMAIL = 'help@stably.ai'
export const ACCOUNT_DELETION_SUPPORT_MAILTO = `mailto:${ACCOUNT_DELETION_SUPPORT_EMAIL}`

export function SupportEmailLink(): React.JSX.Element {
  return (
    <a
      href={ACCOUNT_DELETION_SUPPORT_MAILTO}
      className="text-foreground underline underline-offset-2 transition-opacity hover:opacity-80"
    >
      {ACCOUNT_DELETION_SUPPORT_EMAIL}
    </a>
  )
}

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
  openingTeamId,
  onOpenTeam
}: {
  teams: readonly AccountDeletionTeamBlocker[]
  openingTeamId: string | null
  onOpenTeam: (orgId: string) => void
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
              <Trans
                i18n={i18n}
                i18nKey="settings.deleteAccount.blocker.manualDetail"
                defaults="Email <mail>help@stably.ai</mail> and we’ll help you delete it."
                components={{ mail: <SupportEmailLink /> }}
              />
            </p>
          </div>
          <Button asChild variant="outline" size="xs" className="self-center shrink-0">
            <a href={ACCOUNT_DELETION_SUPPORT_MAILTO}>
              {t('settings.deleteAccount.blocker.emailSupport', 'Email help@')}
            </a>
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="divide-y divide-border rounded-lg border border-border bg-muted/20">
      {teams.map((team) => {
        const isOwner = team.role === 'owner'
        return (
          <div key={team.orgId} className="flex items-start gap-3 px-3.5 py-3">
            <Users aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-medium leading-5">
                {isOwner
                  ? t('settings.deleteAccount.blocker.ownerTitle', 'You own {{name}}', {
                      name: team.name
                    })
                  : t('settings.deleteAccount.blocker.memberTitle', 'You’re in {{name}}', {
                      name: team.name
                    })}
              </p>
              <p className="mt-0.5 text-xs leading-[18px] text-muted-foreground">
                {isOwner
                  ? t(
                      'settings.deleteAccount.blocker.ownerDetail',
                      'Make someone else the owner and ask them to remove you, or delete the team.'
                    )
                  : t(
                      'settings.deleteAccount.blocker.memberDetail',
                      'Ask an admin at {{name}} to remove you from the team, then delete your account.',
                      { name: team.name }
                    )}
              </p>
            </div>
            {isOwner ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="self-center shrink-0"
                disabled={openingTeamId === team.orgId}
                onClick={() => onOpenTeam(team.orgId)}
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

export function AccountDeletionErrorNotice({
  title,
  detail
}: {
  title: string
  detail: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      role="alert"
      className="flex items-start gap-3 rounded-lg border border-border bg-muted/20 px-3.5 py-3"
    >
      <AlertCircle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-destructive" />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium leading-5">{title}</p>
        <p className="mt-0.5 text-xs leading-[18px] text-muted-foreground">{detail}</p>
      </div>
    </div>
  )
}
