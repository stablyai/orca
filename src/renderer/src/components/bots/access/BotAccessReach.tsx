import React, { useState } from 'react'
import {
  ChevronDown,
  GitPullRequest,
  Laptop,
  Mail,
  MessageSquare,
  SquarePen,
  ShieldCheck
} from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  NATIVE_CHAT_PERMISSION_MODE_ICONS,
  nativeChatPermissionModeDescription,
  nativeChatPermissionModeLabel
} from '@/lib/agent-session/options/native-chat-permission-mode-labels'
import type { Bot } from '#shared/bot-types'
import type { GitHubReach } from '#shared/connector-bot-github-contract'
import {
  BOT_ACCESS_COPY,
  ownNameCopy,
  type BotAccessCopyId
} from '#shared/bots/access/bot-access-copy'
import {
  botAccessReach,
  botAccessSummary,
  botStartingPermission,
  type BotAccessApprovers,
  type BotAccessConnector,
  type BotReachLine,
  type BotStartingPermission,
  CONNECTOR_REACH_COPY,
  GOOGLE_REACH_COPY,
  type GoogleReachArea
} from '#shared/bots/access/bot-access-reach'
import {
  finalSentenceStop,
  joinSentences,
  sentenceSeparatorAfter
} from '#shared/text/sentence-joining'
import { botAgentLabel } from '../core/bot-presentation'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostAgentCatalogRevision } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import type { HostStructuredAgentsStatuses } from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import { useBotGoogleReach } from '../google/google-connect-client'
import { useBotAccessPlace } from './use-bot-access-place'
import { useBotNewChatPermission } from '../settings-view/use-bot-new-chat-permission'
import { useBotConnectorPaged } from '@/lib/bots/settings/bot-connector-page'

const copy = (t: Translate, id: BotAccessCopyId, values: Record<string, unknown> = {}): string =>
  t(`bots.access.${id}`, BOT_ACCESS_COPY[id], values)

/** What the desktop reads to word a bot's access: its starting permission and whether Google reaches. */
export function useBotAccessSignals(bot: Bot): {
  permission: BotStartingPermission
  google: GoogleReachArea[]
  /** Google is on but its status isn't known yet, so it may reach anything. */
  googleUnknown: boolean
} {
  const appDefault = useBotNewChatPermission(bot)
  const { areas, unknown } = useBotGoogleReach(bot)
  return {
    permission: botStartingPermission(bot, appDefault ?? null),
    google: areas,
    googleUnknown: unknown
  }
}

/** Show the access consequence before anyone is added. */
export function BotAccessControlLine({
  bot,
  others,
  brief: briefProp,
  outsiders,
  ownNameIn,
  gitHubAs,
  className
}: {
  bot: Bot
  others: readonly string[]
  brief?: boolean
  /** What everyone else gets, said right after the brief line. */
  outsiders?: string | null
  /** The service the bot works in under its own name; see BotWhoCanAskService. */
  ownNameIn?: string
  gitHubAs?: GitHubReach | null
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const place = useBotAccessPlace(bot.hostId)
  const paged = useBotConnectorPaged()
  const brief = briefProp ?? paged
  if (brief) {
    const conditional = others.length === 0
    const ownName = ownNameIn
      ? copy(t, ownNameCopy(ownNameIn)[conditional ? 'ifAdded' : 'brief'], {
          name: bot.name,
          service: ownNameIn,
          account: gitHubAs?.account
        })
      : null
    // Without GitHub there, "here" on its page would promise it.
    if (ownName || (place.local && gitHubAs !== null)) {
      return (
        <p className={className}>
          {joinSentences([
            ownName ?? copy(t, conditional ? 'controlBriefIfAdded' : 'controlBrief'),
            outsiders ?? ''
          ])}
        </p>
      )
    }
    const id = conditional ? 'controlBriefIfAddedOnHost' : 'controlBriefOnHost'
    const computerSlot = '{computer}'
    const [before, after] = copy(t, id, { computer: computerSlot }).split(computerSlot)
    return (
      <p className={className}>
        <span className={conditional ? 'inline-flex max-w-full align-bottom' : 'wrap-anywhere'}>
          <span className={conditional ? 'shrink-0 whitespace-pre' : undefined}>{before}</span>
          <bdi className={conditional ? 'min-w-0 truncate' : undefined} title={place.computer}>
            {place.computer}
          </bdi>
          <span className={conditional ? 'shrink-0 whitespace-pre' : undefined}>{after}</span>
        </span>
        {outsiders ? `${sentenceSeparatorAfter(after || place.computer)}${outsiders}` : null}
      </p>
    )
  }
  const { control } = botAccessSummary(others)
  return (
    <p className={className}>
      {copy(t, control.id, { ...control.values, name: bot.name, ...place })}
    </p>
  )
}

function permissionWords(
  t: Translate,
  bot: Bot,
  line: Extract<BotReachLine, { kind: 'permission' }>,
  statuses?: HostStructuredAgentsStatuses
): { title: string; detail: string; Icon: React.ElementType } {
  const { mode, fellBackFrom } = line.permission
  const notes = line.notes.map((id) =>
    copy(t, id, {
      name: bot.name,
      agent: botAgentLabel(bot.agent, bot.hostId, statuses),
      mode: fellBackFrom ? nativeChatPermissionModeLabel(fellBackFrom, t) : ''
    })
  )
  if (!mode) {
    return {
      title: copy(t, 'reachPermissionUnknown'),
      detail: joinSentences(notes),
      Icon: ShieldCheck
    }
  }
  const description = nativeChatPermissionModeDescription(mode, bot.agent, t)
  return {
    title: copy(t, 'reachPermission', { mode: nativeChatPermissionModeLabel(mode, t) }),
    detail: joinSentences([`${description}${finalSentenceStop(description)}`, ...notes]),
    Icon: NATIVE_CHAT_PERMISSION_MODE_ICONS[mode]
  }
}

const CONNECTOR_ICON: Record<BotAccessConnector, React.ElementType> = {
  linear: SquarePen,
  slack: MessageSquare,
  github: GitPullRequest,
  discord: MessageSquare,
  teams: MessageSquare,
  telegram: MessageSquare,
  lark: MessageSquare,
  plugin: MessageSquare
}

function reachWords(
  t: Translate,
  bot: Bot,
  line: BotReachLine,
  place: { computer: string },
  ownNameIn?: string,
  gitHubAs?: GitHubReach | null,
  statuses?: HostStructuredAgentsStatuses
): { title: string; detail?: string; Icon: React.ElementType } {
  switch (line.kind) {
    case 'computer':
      return {
        title: copy(t, 'reachComputer', place),
        detail: copy(t, 'reachComputerDetail'),
        Icon: Laptop
      }
    case 'permission':
      return permissionWords(t, bot, line, statuses)
    case 'connector':
      return {
        title:
          line.connector === 'github' && gitHubAs
            ? copy(t, gitHubAs.copy, { account: gitHubAs.account })
            : ownNameIn
              ? copy(t, 'reachOwnName', { name: bot.name, service: ownNameIn })
              : copy(t, CONNECTOR_REACH_COPY[line.connector], { name: bot.name }),
        Icon: CONNECTOR_ICON[line.connector]
      }
    case 'google':
      return { title: copy(t, GOOGLE_REACH_COPY[line.area ?? 'unknown']), Icon: Mail }
  }
}

/** What anyone who can ask the bot reaches through it, one line each. */
function BotAccessReachList({
  bot,
  connector,
  approvers,
  ownNameIn,
  gitHubAs,
  className
}: {
  bot: Bot
  connector: BotAccessConnector | null
  approvers?: BotAccessApprovers
  ownNameIn?: string
  gitHubAs?: GitHubReach | null
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const { revision, statuses } = useHostAgentCatalogRevision(bot.hostId)
  const place = useBotAccessPlace(bot.hostId)
  const { permission, google } = useBotAccessSignals(bot)
  const lines = botAccessReach({
    agent: bot.agent,
    permission,
    connector: gitHubAs === null ? null : connector,
    google,
    approvers
  })
  return (
    <ul className={className ?? 'space-y-2.5 text-sm'}>
      {lines.map((line) => {
        const { title, detail, Icon } = recomputeOn([revision, statuses], () =>
          reachWords(t, bot, line, place, ownNameIn, gitHubAs, statuses)
        )
        return (
          <li
            key={line.kind === 'google' ? `google:${line.area}` : line.kind}
            className="flex gap-2.5"
          >
            <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0">
              {title}
              {detail ? (
                <span className="block text-xs leading-5 text-muted-foreground">{detail}</span>
              ) : null}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

/** Collapsed by default: what anyone who can ask the bot reaches through it. */
export function BotAccessDetails({
  bot,
  others,
  connector,
  approvers,
  ownNameIn,
  gitHubAs
}: {
  bot: Bot
  others: number
  connector: BotAccessConnector
  approvers?: BotAccessApprovers
  ownNameIn?: string
  gitHubAs?: GitHubReach | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const [reachOpen, setReachOpen] = useState(false)
  if (others === 0) {
    return null
  }
  return (
    <div className="mt-2.5">
      <Collapsible open={reachOpen} onOpenChange={setReachOpen}>
        <CollapsibleTrigger variant="row">
          {copy(t, 'reachHeading', { name: bot.name })}
          <ChevronDown
            className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180"
            aria-hidden
          />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <BotAccessReachList
            bot={bot}
            connector={connector}
            approvers={approvers}
            ownNameIn={ownNameIn}
            gitHubAs={gitHubAs}
            className="space-y-2.5 pt-1.5 text-sm"
          />
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
