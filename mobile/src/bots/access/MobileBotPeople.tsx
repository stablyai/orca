// Who has the bot and what each may do, for its owner. Sharing it and changing a level happen on the
// computer, whose calls a phone is refused. The desktop's list in Settings › Sharing.
import type { ReactNode } from 'react'
import { Mail } from 'lucide-react-native'
import { BOTS_SHARE_LEVELS_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { isBotLevelsReleased } from '#shared/bots/sharing/bot-levels-release'
import {
  teamSharePeople,
  teamSharePersonWaiting,
  type TeamSharePerson
} from '#shared/bots/sharing/bot-share-people'
import { ListGroup, ListRow } from '../../components/list/ListGroup'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { DrillRow } from '../../host-screen/workspace-options/workspace-option-rows'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import type { PhoneBot } from '../core/host-bots-operations'
import type { SettingsFeature, SettingsRootPage } from '../settings/MobileBotSettingsRoot'
import { MobilePersonFace, MobileWhoCanAskOwnerRow, WHO_FACE_INSET } from './MobileWhoCanAskRows'

export function useMobileBotPeopleSettings(
  bot: PhoneBot,
  context: {
    banner: ReactNode
    page: SettingsRootPage | null
    setPage: (page: SettingsRootPage) => void
    back: { label: string; onPress: () => void }
  }
): SettingsFeature {
  const t = useMobileTranslation()
  const levels = useRouteCapability(BOTS_SHARE_LEVELS_CAPABILITY) && isBotLevelsReleased()
  // The team alone asks everybody on it, so who hasn't accepted would only repeat the team.
  const people = teamSharePeople(bot.shares).filter(
    (person) => !person.fromTeam || !teamSharePersonWaiting(person)
  )
  if (!levels || bot.shareViewer || (people.length === 0 && context.page !== 'people')) {
    return { rows: [], page: null }
  }
  return {
    rows: [
      {
        key: 'people',
        group: 'access',
        node: (
          <DrillRow
            label={t('bots.people.title', 'People')}
            value={String(people.length)}
            onPress={() => context.setPage('people')}
          />
        )
      }
    ],
    page:
      context.page === 'people' ? (
        <>
          <SheetHeader title={t('bots.people.title', 'People')} onBack={context.back} />
          {context.banner}
          <ListGroup separatorInset={WHO_FACE_INSET}>
            <MobileWhoCanAskOwnerRow bot={bot} />
            {people.map((person) => (
              <PersonRow key={person.key} person={person} />
            ))}
          </ListGroup>
        </>
      ) : null
  }
}

function PersonRow({ person }: { person: TeamSharePerson }) {
  const t = useMobileTranslation()
  const invite = person.kind === 'invite'
  const name = invite ? person.email : person.name
  const email = name === person.email ? [] : [person.email]
  const declined = person.kind === 'account' && person.answer === 'declined'
  return (
    <ListRow
      leading={<MobilePersonFace id={person.email} name={name} mark={invite ? Mail : undefined} />}
      title={name}
      subtitle={[...waitingWords(person, t), ...email].join(' · ') || undefined}
      // Whole, or two people of one name could read alike.
      wrapTitle
      subtitleLines={0}
      valueLines={2}
      value={
        person.blocked
          ? t('bots.people.blocked', 'Blocked by your team')
          : declined
            ? undefined
            : person.level === 'admin'
              ? t('bots.people.admin', 'Admin')
              : t('bots.people.member', 'Member')
      }
    />
  )
}

function waitingWords(person: TeamSharePerson, t: Translate): string[] {
  return !teamSharePersonWaiting(person)
    ? []
    : person.kind === 'account' && person.answer === 'declined'
      ? [t('bots.people.declined', 'Declined')]
      : person.emailed === false
        ? [t('bots.people.emailNotSent', 'Email not sent')]
        : [t('bots.people.invited', 'Invited')]
}
