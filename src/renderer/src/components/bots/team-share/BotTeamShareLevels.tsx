// The levels on an agent's people list: what each person may do, as one value and one menu per row.
import { Ellipsis, Mail, Trash2, UserPlus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useBotHostHas } from '@/lib/bot-host-status'
import { ContextMenuRadioGroup, ContextMenuRadioItem } from '@/components/ui/context-menu'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { BOTS_SHARE_LEVELS_CAPABILITY } from '#shared/bot-runtime-capabilities'
import type { Bot } from '#shared/bot-types'
import { isBotChatSharingReleased } from '#shared/bots/sharing/bot-chat-sharing-release'
import { isBotLevelsReleased } from '#shared/bots/sharing/bot-levels-release'
import { BOT_SHARE_LEVELS } from '#shared/bots/sharing/bot-share-role'
import type { TeamSharePerson } from '#shared/bots/sharing/bot-share-people'
import {
  shareLevelName,
  teamSharePersonRole,
  teamShareResendable,
  type TeamSharePersonActions
} from './bot-team-share-people'

/** Whether the agent's computer knows levels, so this window shows and sets them. */
export function useBotShareLevels(bot: Pick<Bot, 'hostId'>): boolean {
  return useBotHostHas(bot.hostId, BOTS_SHARE_LEVELS_CAPABILITY) && isBotLevelsReleased()
}

type Choice = { value: string; name: string; line?: string }

/** What a row may be set to, and what it is now. Picking that again does nothing. */
type LevelChoice = {
  value: Choice
  choices: readonly Choice[]
  onPick: (value: string) => void
  saving?: boolean
}

/** The choices in a row's menu, under ⋯ or on right-click. */
export function LevelChoices({
  level: { value, choices, onPick, saving },
  menu = 'dropdown'
}: {
  level: LevelChoice
  menu?: 'dropdown' | 'context'
}): React.JSX.Element {
  const [Group, Item] =
    menu === 'context'
      ? [ContextMenuRadioGroup, ContextMenuRadioItem]
      : [DropdownMenuRadioGroup, DropdownMenuRadioItem]
  return (
    <Group value={value.value} onValueChange={(next) => next !== value.value && onPick(next)}>
      {choices.map((choice) => (
        <Item key={choice.value} value={choice.value} indicator="check" disabled={saving}>
          <span className="min-w-0 wrap-anywhere">
            <span className="block">{choice.name}</span>
            {choice.line ? (
              <span className="block text-xs text-muted-foreground">{choice.line}</span>
            ) : null}
          </span>
        </Item>
      ))}
    </Group>
  )
}

/** A row's value, and the menu that changes it. */
function LevelMenu({
  label,
  value,
  level,
  disabled = false,
  children
}: {
  label: string
  /** What the row says it is now. */
  value: string
  level: LevelChoice | null
  disabled?: boolean
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <>
      <span className="pr-1.5 text-xs text-muted-foreground">{value}</span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-xs" aria-label={label} disabled={disabled}>
            <Ellipsis className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-w-md min-w-72">
          {level ? <LevelChoices level={level} /> : null}
          {children}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}

function levelChoices(
  t: Translate,
  agent: string
): Record<(typeof BOT_SHARE_LEVELS)[number], Choice> {
  return {
    member: {
      value: 'member',
      name: shareLevelName(t, 'member'),
      line: isBotChatSharingReleased()
        ? t(
            'bots.teamShare.level.memberLineShared',
            'Uses {{agent}}. Sees their own chats and chats shared with them.',
            { agent }
          )
        : t('bots.teamShare.level.memberLine', 'Uses {{agent}}. Sees only their own chats.', {
            agent
          })
    },
    admin: {
      value: 'admin',
      name: shareLevelName(t, 'admin'),
      line: t('bots.teamShare.level.adminLine', 'Sees all chats and can change {{agent}}.', {
        agent
      })
    }
  }
}

/** A person's level to pick; null for somebody who declined or is blocked, and where the computer knows no levels. */
export function personLevel(
  t: Translate,
  agent: string,
  person: TeamSharePerson,
  { onSetLevel, savingLevels }: Pick<TeamSharePersonActions, 'onSetLevel' | 'savingLevels'>
): LevelChoice | null {
  if (
    !onSetLevel ||
    person.blocked ||
    (person.kind === 'account' && person.answer === 'declined')
  ) {
    return null
  }
  const levels = levelChoices(t, agent)
  return {
    value: levels[person.level ?? 'member'],
    choices: BOT_SHARE_LEVELS.map((level) => levels[level]),
    onPick: (next) => onSetLevel(person, next === 'admin' ? 'admin' : 'member'),
    saving: savingLevels.has(person.key)
  }
}

export function EveryoneLevelMenu({
  agent,
  title,
  on,
  disabled,
  onSwitch
}: {
  agent: string
  title: string
  on: boolean
  disabled: boolean
  onSwitch: (on: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { member } = levelChoices(t, agent)
  const none = { value: 'none', name: t('bots.teamShare.level.none', 'No access') }
  return (
    <LevelMenu
      label={t('bots.teamShare.personActions', 'Actions for {{name}}', { name: title })}
      value={on ? member.name : none.name}
      level={{
        value: on ? member : none,
        choices: [none, member],
        onPick: (next) => onSwitch(next === 'member')
      }}
      disabled={disabled}
    />
  )
}

export function PersonLevelMenu({
  agent,
  person,
  label,
  ...actions
}: TeamSharePersonActions & {
  agent: string
  person: TeamSharePerson
  /** Their name, told apart from somebody else's who has the same. */
  label: string
}): React.JSX.Element {
  const t = useTranslate()
  const { onRemove, onResend, onShareAgain } = actions
  const declined = person.kind === 'account' && person.answer === 'declined' && !person.blocked
  const level = personLevel(t, agent, person, actions)
  const value = teamSharePersonRole(person, t)
  const removable = !person.fromTeam
  // Nothing in the menu: somebody only the owner changes, or from the team.
  if (!level && (person.fixed || (!declined && !teamShareResendable(person) && !removable))) {
    return <span className="pr-1 text-xs text-muted-foreground">{value}</span>
  }
  return (
    <LevelMenu
      value={value}
      label={t('bots.teamShare.personActions', 'Actions for {{name}}', { name: label })}
      level={level}
    >
      {level && removable ? <DropdownMenuSeparator /> : null}
      {teamShareResendable(person) ? (
        <DropdownMenuItem onSelect={() => onResend(person)}>
          <Mail />
          {t('bots.teamShare.resendInvite', 'Resend invite')}
        </DropdownMenuItem>
      ) : null}
      {declined ? (
        <DropdownMenuItem onSelect={() => onShareAgain(person)}>
          <UserPlus />
          {t('bots.teamShare.shareAgain', 'Share again')}
        </DropdownMenuItem>
      ) : null}
      {!removable ? null : (
        <DropdownMenuItem variant="destructive" onSelect={() => onRemove(person)}>
          <Trash2 />
          {t('bots.teamShare.remove', 'Remove')}
        </DropdownMenuItem>
      )}
    </LevelMenu>
  )
}
