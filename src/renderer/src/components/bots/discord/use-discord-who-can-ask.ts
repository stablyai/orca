import { useEffect, useMemo, useState } from 'react'
import type { IntegrationCardStatusTone } from '@/components/integrations/presentation/integration-card-shell'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { botDiscordCalls } from '@/lib/bot-connector-host-calls'
import { useBotDiscordRead, type BotDiscordView } from '@/lib/bot-discord-state'
import { discordMembersOf, type BotDiscordServer } from '../../../../../shared/bot-types'
import {
  BOT_DISCORD_OFF,
  type ConnectorDiscordPeopleResponse,
  type ConnectorDiscordRole
} from '../../../../../shared/connector-bot-discord-contract'
import { BOT_SLACK_DESKTOP_ERRORS } from '../../../../../shared/connector-bot-slack-contract'
import { CONNECTOR_CLIENT_LIMITS } from '../../../../../shared/connectors/connector-cloud-contract'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { BotWhoCanAskFound, BotWhoCanAskService } from '../BotWhoCanAskList'
import { signedOutConnectorFace } from '../orca-cloud-sign-in'
import { useBotHostLabel } from '../use-bot-host-label'
import { botDiscordErrorMessage } from './bot-discord-copy'

export type DiscordCardFace = {
  description: string
  status: { label: string; tone: IntegrationCardStatusTone } | null
  linked: boolean
  installed: boolean
}

export function discordCardFace(
  server: BotDiscordServer,
  view: BotDiscordView,
  hostName: string | null
): DiscordCardFace {
  const name = server.guildName || server.guildId
  const t = translate
  const mk = (
    description: string,
    label: string | null,
    tone: IntegrationCardStatusTone = 'neutral',
    linked = false,
    installed = false
  ): DiscordCardFace => ({ description, status: label ? { label, tone } : null, linked, installed })
  if (view.status === 'loading') {
    return mk(name, t('settings.bots.discordStatus.checking', 'Checking'))
  }
  if (view.status === 'failed' && view.error === BOT_SLACK_DESKTOP_ERRORS.signedOut) {
    return { ...signedOutConnectorFace(), linked: false, installed: false }
  }
  if (view.status !== 'ready') {
    const code = view.status === 'off' ? BOT_DISCORD_OFF : view.error
    return mk(
      botDiscordErrorMessage(code, hostName),
      t('settings.bots.discordStatus.unknown', 'Can’t check')
    )
  }
  const { accounts, guilds } = view.discord
  if (accounts.length === 0) {
    const msg = t(
      'bots.discord.connection.unlinked',
      'Link your Discord account to answer in {{server}}.',
      { server: name }
    )
    return mk(msg, t('settings.bots.discordStatus.linkDiscord', 'Link Discord'), 'attention')
  }
  const live = guilds.find((e) => e.guildId === server.guildId)
  if (!live?.installed || !live.joined) {
    const msg = t('bots.discord.connection.notInstalled', 'Quibo is not installed in {{server}}.', {
      server: name
    })
    return mk(
      msg,
      t('settings.bots.discordStatus.notInstalled', 'Not installed'),
      'attention',
      true
    )
  }
  const by = accounts[0]?.displayName || accounts[0]?.username
  const desc = by
    ? t('bots.discord.connection.installedBy', 'installed by {{name}}', { name: by })
    : name
  return mk(desc, null, 'neutral', true, true)
}

const isEveryone = (r: Pick<ConnectorDiscordRole, 'id' | 'name'>, guildId: string): boolean =>
  r.id === `&${guildId}` || r.id === guildId || r.name.trim().toLowerCase() === '@everyone'

const liveServerRoles = (roles: readonly ConnectorDiscordRole[], guildId: string) =>
  roles.filter((r) => !isEveryone(r, guildId))

export function mapDiscordPeopleToFound(
  guildId: string,
  response: ConnectorDiscordPeopleResponse
): BotWhoCanAskFound {
  const roles = liveServerRoles(response.roles, guildId)
    .sort((a, b) => b.position - a.position)
    .map((r) => ({
      id: r.id.startsWith('&') ? r.id : `&${r.id}`,
      name: r.name.startsWith('@') ? r.name : `@${r.name}`,
      role: true as const,
      color: r.color
    }))
  const people = response.people.map((p) => ({
    id: p.id,
    name: p.name || p.handle || p.id,
    ...(p.handle && { handle: p.handle }),
    ...(p.avatarUrl && { avatarUrl: p.avatarUrl })
  }))
  return { members: [...roles, ...people], complete: response.complete }
}

export function discordRoleMeta(
  memberId: string,
  liveRoles: readonly ConnectorDiscordRole[] | null
): { color?: number; deleted?: boolean } {
  const id = memberId.startsWith('&') ? memberId : `&${memberId}`
  const live = liveRoles?.find((r) => r.id === id || `&${r.id}` === id)
  return !liveRoles ? {} : live ? { color: live.color, deleted: false } : { deleted: true }
}

export function useDiscordWhoCanAsk(
  hostId: ExecutionHostId,
  server: BotDiscordServer,
  ready: boolean
): BotWhoCanAskService {
  const t = useTranslate()
  const hostName = useBotHostLabel(hostId)
  const { guildId } = server
  const place = server.guildName || guildId
  const view = useBotDiscordRead(hostId)
  const acct = view.status === 'ready' ? view.discord.accounts[0] : undefined
  const ownerId = acct?.userId ?? null
  const ownerName = acct ? acct.displayName || acct.username : null
  const [liveRoles, setLiveRoles] = useState<readonly ConnectorDiscordRole[] | null>(null)

  useEffect(() => {
    if (!ready) {
      setLiveRoles(null)
      return
    }
    let active = true
    void botDiscordCalls(hostId)
      .people({ guildId, query: '' })
      .then((res) => active && res.ok && setLiveRoles(liveServerRoles(res.value.roles, guildId)))
    return () => {
      active = false
    }
  }, [hostId, guildId, ready])

  return useMemo((): BotWhoCanAskService => {
    const sv = { server: place }
    return {
      listed: (members) => discordMembersOf(members, guildId),
      stamp: { source: 'discord', workspaceId: guildId },
      max: CONNECTOR_CLIENT_LIMITS.maxBotWorkspaceMembers,
      search: async (query) => {
        const res = await botDiscordCalls(hostId).people({ guildId, query })
        if (!res.ok) {
          return res
        }
        if (query === '') {
          setLiveRoles(liveServerRoles(res.value.roles, guildId))
        }
        return { ok: true, value: mapDiscordPeopleToFound(guildId, res.value) }
      },
      errorMessage: (code) => botDiscordErrorMessage(code, hostName),
      searchPlaceholder: t(
        'bots.discord.whoCanAsk.searchIn',
        'Search Discord roles or people in {{server}}',
        sv
      ),
      rolesHeading: t('bots.discord.whoCanAsk.rolesHeading', 'Discord roles'),
      peopleHeading: t('bots.discord.whoCanAsk.peopleIn', 'Seen in {{server}}', sv),
      addLabel: t('bots.discord.whoCanAsk.add', 'Add people or Discord roles'),
      roleMeta: (memberId) => discordRoleMeta(memberId, liveRoles),
      noMatch: (query) => ({
        title: t('bots.discord.whoCanAsk.noMatch', 'No role or person matching “{{query}}”', {
          query
        }),
        detail: t(
          'bots.discord.whoCanAsk.noMatchDetail',
          'Discord roles and people Quibo has seen in {{server}} can be added. Anyone else gets a reply to ask you.',
          sv
        )
      }),
      ownerId,
      ownerName,
      kind: 'discord',
      connector: 'Discord',
      workspace: place,
      outsiders: ready
        ? t(
            'bots.discord.whoCanAsk.outsiders',
            'Everyone else in {{server}} gets a reply to ask you.',
            sv
          )
        : null,
      notYet: t(
        'bots.discord.whoCanAsk.needsSetup',
        'Finish setup to link Discord and install Quibo in {{server}}, then pick roles or people here.',
        sv
      ),
      accessRequests: null
    }
  }, [hostId, hostName, guildId, place, ready, ownerId, ownerName, liveRoles, t])
}
