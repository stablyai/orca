// An Orca Cloud bot's sharing, drawn as upstream's Settings › Sharing Teammates group: the same Add
// field and people rows, over the cloud bot's grants. Everyone on the team, or only the people
// added, can ask the bot and see its runs; team owners and admins always change it. The connector
// checks every request again, so this only decides what the UI offers.
import React from 'react'
import { ShieldCheck, UserPlus, Users } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import type { GetBotResponse, GrantInput } from '../../../../shared/cloud-bots/cloud-bots-wire'
import { INSET_LIST_HAIRLINES } from '../bots/settings-view/BotSharingPage'
import { SettingsInsetGroup, SettingsInsetRow } from '../bots/settings-view/BotSettingsRows'
import { TeamShareAddField } from '../bots/team-share/BotTeamShareAddField'
import { TeamSharePeopleList, TeamShareRowsInset } from '../bots/team-share/BotTeamShareRows'
import { cloudBotSharing, withTeam } from './cloud-bot-share-grants'
import { useCloudBotTeamShareList } from './use-cloud-bot-team-share-list'

export function CloudBotSharingGroup({
  bot,
  onPutGrants,
  saving = false
}: {
  bot: GetBotResponse
  /** Replaces the grant set (`configure`); resolves true once the server took it. */
  onPutGrants?: (grants: GrantInput[]) => Promise<boolean>
  /** A grant save is in flight. */
  saving?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const sharing = cloudBotSharing(bot.grants)
  const put = onPutGrants ?? (async () => false)
  const list = useCloudBotTeamShareList(bot, put)
  const inputs = sharing.inputs
  // Only someone who may configure edits, and only a set this client can send back whole.
  const editable =
    onPutGrants !== undefined && inputs !== null && bot.me.capabilities.includes('configure')
  const name = bot.bot.name
  return (
    <SettingsInsetGroup
      title={t('bots.sharingPage.teammates', 'Teammates')}
      // Room for the Add field's suggestions to open past the group.
      overflowVisible
      foot={t(
        'cloudBots.sharing.foot',
        'Only people on your Orca team. Orca checks again on every request, so someone who leaves the team loses access.'
      )}
    >
      <SettingsInsetRow
        icon={<Users />}
        title={t('cloudBots.sharing.everyone', 'Everyone on the team')}
        detail={t('cloudBots.sharing.everyoneDetail', 'Can ask {{name}} and see its runs', {
          name
        })}
        wrapDetail
        value={
          editable
            ? undefined
            : sharing.team
              ? t('bots.settingsView.sharingOn', 'On')
              : t('bots.settingsPage.off', 'Off')
        }
        end={
          editable ? (
            <Switch
              size="compact"
              checked={sharing.team}
              disabled={saving}
              aria-label={t('cloudBots.sharing.everyone', 'Everyone on the team')}
              onCheckedChange={(on) => void (inputs && put(withTeam(inputs, on)))}
            />
          ) : undefined
        }
      />
      <SettingsInsetRow
        icon={<ShieldCheck />}
        title={t('cloudBots.sharing.admins', 'Team owners and admins')}
        detail={t(
          'cloudBots.sharing.adminsDetail',
          'Can also change its settings and who can use it'
        )}
        wrapDetail
      />
      {editable ? (
        <div data-inset-row="" className="flex min-w-0 items-center gap-2.5 py-2 pr-2.5 pl-3">
          <UserPlus className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <TeamShareAddField {...list} />
          <Button
            variant="outline"
            size="sm"
            disabled={list.staged.length === 0 || saving}
            onClick={() => void list.onShare()}
          >
            {t('bots.sharingPage.add', 'Add')}
          </Button>
        </div>
      ) : null}
      {editable ? (
        <TeamShareRowsInset.Provider value>
          <TeamSharePeopleList {...list} className={INSET_LIST_HAIRLINES} />
        </TeamShareRowsInset.Provider>
      ) : (
        // Read-only: the same people, without remove buttons.
        list.people.map((person) => (
          <SettingsInsetRow
            key={person.key}
            title={person.kind === 'account' ? person.name : person.email}
            detail={person.email || undefined}
          />
        ))
      )}
    </SettingsInsetGroup>
  )
}
