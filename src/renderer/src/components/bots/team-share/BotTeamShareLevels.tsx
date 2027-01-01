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
import { useTranslate } from '@/i18n/use-translate'
import { BOTS_SHARE_LEVELS_CAPABILITY } from '#shared/bot-runtime-capabilities'
import type { Bot } from '#shared/bot-types'
import { isBotLevelsReleased } from '#shared/bots/sharing/bot-levels-release'
import { BOT_SHARE_LEVELS } from '#shared/bots/sharing/bot-share-role'
import {
  shareLevelName,
  teamSharePersonName,
  teamShareResendable,
  type TeamSharePerson,
  type TeamSharePersonActions
} from './bot-team-share-people'

/** Whether the agent's computer knows levels, so this window shows and sets them. */
export function useBotShareLevels(bot: Pick<Bot, 'hostId'>): boolean {
  return useBotHostHas(bot.hostId, BOTS_SHARE_LEVELS_CAPABILITY) && isBotLevelsReleased()
}

type Choice = { value: string; name: string; line?: string }

/** A row's value, and the menu that changes it. */
function LevelMenu({
  label,
  value,
  choices,
  onPick,
  disabled = false,
  children
}: {
  label: string
  value: Choice
  choices: readonly Choice[]
  onPick: (value: string) => void
  disabled?: boolean
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <>
      <span className="pr-1.5 text-xs text-muted-foreground">{value.name}</span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-xs" aria-label={label} disabled={disabled}>
            <Ellipsis className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72">
          {choices.length > 0 ? (
            <DropdownMenuRadioGroup value={value.value} onValueChange={onPick}>
              {choices.map((choice) => (
                <DropdownMenuRadioItem key={choice.value} value={choice.value} indicator="check">
                  <span className="min-w-0">
                    <span className="block">{choice.name}</span>
                    {choice.line ? (
                      <span className="block text-xs text-muted-foreground">{choice.line}</span>
                    ) : null}
                  </span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          ) : null}
          {children}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}

function useLevelChoices(agent: string): Record<(typeof BOT_SHARE_LEVELS)[number], Choice> {
  const t = useTranslate()
  return {
    member: {
      value: 'member',
      name: shareLevelName(t, 'member'),
      line: t('bots.teamShare.level.memberLine', 'Own chats with {{agent}}.', { agent })
    },
    admin: {
      value: 'admin',
      name: shareLevelName(t, 'admin'),
      line: t('bots.teamShare.level.adminLine', 'Changes {{agent}} and sees all chats.', { agent })
    }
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
  const { member } = useLevelChoices(agent)
  const none = { value: 'none', name: t('bots.teamShare.level.none', 'No access') }
  return (
    <LevelMenu
      label={t('bots.teamShare.personActions', 'Actions for {{name}}', { name: title })}
      value={on ? member : none}
      choices={[none, member]}
      disabled={disabled}
      onPick={(next) => (next === 'member') !== on && onSwitch(!on)}
    />
  )
}

export function PersonLevelMenu({
  agent,
  person,
  onSetLevel,
  onRemove,
  onResend,
  onShareAgain
}: TeamSharePersonActions & {
  agent: string
  person: TeamSharePerson
  onSetLevel: NonNullable<TeamSharePersonActions['onSetLevel']>
}): React.JSX.Element {
  const t = useTranslate()
  const levels = useLevelChoices(agent)
  const declined = person.kind === 'account' && person.answer === 'declined'
  return (
    <LevelMenu
      label={t('bots.teamShare.personActions', 'Actions for {{name}}', {
        name: teamSharePersonName(person)
      })}
      value={declined ? { value: '', name: '' } : levels[person.level ?? 'member']}
      choices={declined ? [] : BOT_SHARE_LEVELS.map((level) => levels[level])}
      onPick={(next) => {
        // Picked for somebody from the team, the same level becomes their own.
        if (next !== person.level || person.fromTeam) {
          onSetLevel(person, next === 'admin' ? 'admin' : 'member')
        }
      }}
    >
      {declined || person.fromTeam ? null : <DropdownMenuSeparator />}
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
      {person.fromTeam ? null : (
        <DropdownMenuItem variant="destructive" onSelect={() => onRemove(person)}>
          <Trash2 />
          {t('bots.teamShare.remove', 'Remove')}
        </DropdownMenuItem>
      )}
    </LevelMenu>
  )
}
