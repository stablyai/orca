// Who can ask, administer, inspect, operate, approve and merge, as the server lists them. Someone who
// can change settings turns "everyone on the team" on or off for asking and seeing runs: access to
// this bot itself, unlike Share a copy.
import React from 'react'
import { Switch } from '@/components/ui/switch'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { GetBotResponse, GrantInput } from '../../../../shared/cloud-bots/cloud-bots-wire'
import { SettingsInsetGroup, SettingsInsetRow } from '../bots/settings-view/BotSettingsRows'
import {
  cloudBotHolders,
  type CloudBotCapability,
  type CloudBotHolder
} from './cloud-bot-access-holders'
import { hasTeamGrant, withTeamGrant } from './cloud-bot-team-grants'

const CAPABILITY_ORDER: readonly CloudBotCapability[] = [
  'ask',
  'configure',
  'inspect',
  'operate',
  'approve',
  'merge'
]

/** Where a team-wide grant is a normal choice (DESIGN 6.3 defaults). */
const TEAM_SWITCHES: ReadonlySet<CloudBotCapability> = new Set(['ask', 'inspect'])

function capabilityTitle(capability: CloudBotCapability, t: Translate): string {
  switch (capability) {
    case 'ask':
      return t('cloudBots.access.can.ask', 'Ask for work')
    case 'configure':
      return t('cloudBots.access.can.configure', 'Change settings and access')
    case 'inspect':
      return t('cloudBots.access.can.inspect', 'See runs, transcripts and code')
    case 'operate':
      return t('cloudBots.access.can.operate', 'Stop, retry and take over runs')
    case 'approve':
      return t('cloudBots.access.can.approve', 'Approve PRs')
    case 'merge':
      return t('cloudBots.access.can.merge', 'Merge PRs')
  }
}

function holderName(holder: CloudBotHolder, t: Translate): string {
  switch (holder.kind) {
    case 'team':
      return t('cloudBots.access.holder.team', 'Everyone on the team')
    case 'admins':
      return t('cloudBots.access.holder.admins', 'Team owners and admins')
    case 'requester':
      return t('cloudBots.access.holder.requester', 'The member who asked, on their own runs')
    case 'user':
      return holder.name ?? t('cloudBots.access.holder.member', 'A team member')
  }
}

function holdersLine(
  explicit: readonly CloudBotHolder[],
  implicit: readonly CloudBotHolder[],
  mine: boolean,
  t: Translate
): string {
  const named = explicit.map((holder) => holderName(holder, t)).join(' · ')
  const implied = implicit.map((holder) => holderName(holder, t)).join(' · ')
  if (named && implied) {
    return t('cloudBots.access.holdersAlso', '{{named}} · also {{implied}}', { named, implied })
  }
  if (named || implied) {
    return named || implied
  }
  return mine
    ? t('cloudBots.access.holder.onlyYou', 'No one else')
    : t('cloudBots.access.holder.none', 'No one yet')
}

export function CloudBotWhoCanGroup({
  bot,
  onPutGrants,
  pending
}: {
  bot: GetBotResponse
  /** Replaces the grant set (`configure`); resolves once the server answered. */
  onPutGrants?: (grants: GrantInput[], key: string) => void
  pending?: ReadonlySet<string>
}): React.JSX.Element {
  const t = useTranslate()
  const holders = cloudBotHolders(bot)
  const mine = new Set(bot.me.capabilities)
  const canEdit = mine.has('configure') && onPutGrants !== undefined
  return (
    <SettingsInsetGroup
      title={t('cloudBots.access.whoCan', 'Who can')}
      foot={t(
        'cloudBots.access.whoCanFoot',
        'Only current team members. Orca checks again on every action.'
      )}
    >
      {CAPABILITY_ORDER.map((capability) => {
        const { explicit, implicit } = holders[capability]
        const team = hasTeamGrant(bot.grants, capability)
        const next = canEdit ? withTeamGrant(bot.grants, capability, !team) : null
        const key = `grant:${capability}`
        const title = capabilityTitle(capability, t)
        return (
          <SettingsInsetRow
            key={capability}
            title={title}
            detail={holdersLine(explicit, implicit, mine.has(capability), t)}
            wrapDetail
            value={
              TEAM_SWITCHES.has(capability) && next
                ? null
                : mine.has(capability)
                  ? t('cloudBots.access.you', 'You can')
                  : null
            }
            end={
              TEAM_SWITCHES.has(capability) && next ? (
                <Switch
                  size="compact"
                  checked={team}
                  disabled={pending?.has(key)}
                  aria-label={t('cloudBots.access.teamSwitch', 'Everyone on the team: {{what}}', {
                    what: title
                  })}
                  onCheckedChange={() => onPutGrants!(next, key)}
                />
              ) : undefined
            }
          />
        )
      })}
    </SettingsInsetGroup>
  )
}
