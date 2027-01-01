// @protected-copy scope=file
// What an invite gives (Full access or View only), what the owner's warning says of each, and what the
// view-only page adds. A language pack must never make one access read as the other.
import { useContext, useId } from 'react'
import { Eye, ShieldAlert } from 'lucide-react'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { BOT_SHARE_PAGE_PARTS, type BotSharePagePart } from '#shared/bots/sharing/bot-share-page'
import { TONE } from '../access/bot-access-confirm'
import type { TeamShareAccess, TeamShareOtherAccess } from './bot-team-share-people'
import { TeamShareRowsInset } from './BotTeamShareRows'
import { teamShareWarning } from './team-share-warning'
import type { BotTeamShareList, ViewOnlyPageChoices } from './use-bot-team-share-list'

const ACCESSES = ['full', 'view'] as const satisfies readonly TeamShareAccess[]

const accessLabel = (t: Translate, access: TeamShareAccess): string =>
  access === 'view'
    ? t('bots.viewOnly.label', 'View only')
    : t('bots.teamShare.fullAccess', 'Full access')

/** Which access the people added next get. */
export function TeamShareAccessPicker({
  access,
  onAccessChange,
  disabled
}: {
  access: TeamShareAccess
  onAccessChange: (access: TeamShareAccess) => void
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Label htmlFor={id} variant="settings" className="min-w-0 flex-1">
        {t('bots.teamShare.accessLabel', 'New people get')}
      </Label>
      <Select
        value={access}
        disabled={disabled}
        onValueChange={(value) => {
          const next = ACCESSES.find((each) => each === value)
          if (next) {
            onAccessChange(next)
          }
        }}
      >
        <SelectTrigger id={id} size="sm" className="w-fit">
          <SelectValue />
        </SelectTrigger>
        <SelectContent align="end">
          {ACCESSES.map((each) => (
            <SelectItem key={each} value={each}>
              {accessLabel(t, each)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

/** What the picked access gives, for the foot of both share lists. */
export function teamShareAccessNote(
  t: Translate,
  access: TeamShareAccess,
  { name, host, everyone }: { name: string; host: string; everyone: BotTeamShareList['everyone'] }
): string {
  return access === 'view'
    ? t(
        'bots.teamShare.viewOnlyNote',
        'People you add as View only can open one page about {{name}}. They can’t chat with it, open its files or use your accounts.',
        { name }
      )
    : teamShareWarning(t, name, host, everyone)
}

/** Over the people listed: beside the team they are those with full access, unless View only ones are too. */
export function teamSharePeopleTitle(
  t: Translate,
  { beyondTeam, people }: Pick<BotTeamShareList, 'beyondTeam' | 'people'>
): string {
  return beyondTeam && !people.some(({ viewOnly }) => viewOnly)
    ? t('bots.teamShare.fullAccess', 'Full access')
    : t('bots.teamShare.peopleWithAccess', 'People with access')
}

export function TeamShareAccessIcon({ access }: { access: TeamShareAccess }): React.JSX.Element {
  return access === 'view' ? (
    <Eye className="mt-px size-3.5 shrink-0" aria-hidden />
  ) : (
    <ShieldAlert className={cn('mt-px size-3.5 shrink-0', TONE.high.icon)} aria-hidden />
  )
}

/** Why the typed person can't be added with the picked access: they have the other one, or the team's. */
export function teamShareOtherAccessText(t: Translate, other: TeamShareOtherAccess): string {
  if (other === 'team') {
    return t(
      'bots.teamShare.alreadyTeam',
      'Already shared with them through the team. Turn off Everyone on the team to add them as View only.'
    )
  }
  return other === 'view'
    ? t(
        'bots.teamShare.alreadyViewOnly',
        'Already on the list as View only. Remove them first to give full access.'
      )
    : t(
        'bots.teamShare.alreadyFull',
        'Already on the list with full access. Remove them first to add them as View only.'
      )
}

function partWords(t: Translate, part: BotSharePagePart): { title: string; detail: string } {
  switch (part) {
    case 'itemTitles':
      return {
        title: t('bots.teamShare.page.itemTitles', 'Titles of open items'),
        detail: t(
          'bots.teamShare.page.itemTitlesDetail',
          'Email addresses, keys and passwords that Orca recognizes are left out'
        )
      }
    case 'automations':
      return {
        title: t('bots.teamShare.page.automations', 'Automation names'),
        detail: t('bots.teamShare.page.automationsDetail', 'The ones that are on')
      }
    case 'access':
      return {
        title: t('bots.teamShare.page.access', 'Access details'),
        detail: t(
          'bots.teamShare.page.accessDetail',
          'Connected services, permissions and who can ask'
        )
      }
  }
}

export const viewOnlyPageTitle = (t: Translate): string =>
  t('bots.teamShare.page.title', 'What the View only page adds')

export const viewOnlyPageNote = (t: Translate): string =>
  t(
    'bots.teamShare.page.always',
    'The page always shows the name, picture, purpose, your name, whether it’s paused, and how many items it has.'
  )

/** The three parts the owner may add to the page, off until turned on. */
export function ViewOnlyPageSwitches({
  shows,
  saving,
  onShow
}: ViewOnlyPageChoices): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const inset = useContext(TeamShareRowsInset)
  return (
    <ul data-inset-row={inset ? '' : undefined}>
      {BOT_SHARE_PAGE_PARTS.map((part) => {
        const { title, detail } = partWords(t, part)
        return (
          <li
            key={part}
            className={cn(
              'flex min-h-11 items-center gap-3 py-1.5',
              inset ? 'pr-2.5 pl-3' : 'px-6'
            )}
          >
            <Label htmlFor={`${id}-${part}`} className="block min-w-0 flex-1">
              <span className="block truncate text-[13px] leading-5 font-medium">{title}</span>
              <span
                id={`${id}-${part}-detail`}
                className="block text-xs font-normal text-muted-foreground"
              >
                {detail}
              </span>
            </Label>
            <Switch
              id={`${id}-${part}`}
              aria-describedby={`${id}-${part}-detail`}
              checked={shows[part] === true}
              disabled={saving !== null}
              pending={saving === part ? 'saving' : undefined}
              onCheckedChange={(checked) => onShow(part, checked)}
            />
          </li>
        )
      })}
    </ul>
  )
}
