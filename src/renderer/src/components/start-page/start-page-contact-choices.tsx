import type { StartPageContactsProps } from '@/lib/workspace/creation/start-page-composer-props'
import { useMemo } from 'react'
import type { AgentPickerChoice } from '@/components/agent/agent-picker-search-rows'
import { BotAvatar } from '@/components/bots/avatars/BotAvatar'
import { BotGroupFaces } from '@/components/bots/groups/BotGroupFaces'
import { BotFaceIcon } from '@/components/icons/BotFaceIcon'
import { useTranslate } from '@/i18n/use-translate'
import { botRefKey } from '@/lib/bot-hosts'
import { botGroupFaces } from '#shared/bots/groups/bot-group-face-layout'
import type { StartPageContact } from '@/lib/workspace/creation/start-page-contact-pick'

const LISTED = 2

export function ContactPicture({
  contact
}: {
  contact: StartPageContact | undefined
}): React.JSX.Element {
  const [first] = contact?.members ?? []
  if (contact?.kind === 'group') {
    return (
      <BotGroupFaces
        faces={botGroupFaces(contact.members, botRefKey)}
        slot={16}
        className="size-4"
      />
    )
  }
  return first ? (
    <BotAvatar bot={first} className="size-4 shrink-0 rounded-full text-[9px]" />
  ) : (
    <BotFaceIcon className="size-4" />
  )
}

/** Bots and groups atop the box's own agent menu; past the first two, its search or a click finds them. */
export function useStartPageContactChoices(
  { offered, list, pickedKey, onPick }: StartPageContactsProps,
  pickedName?: string
): readonly AgentPickerChoice[] {
  const t = useTranslate()
  return useMemo(() => {
    if (!offered) {
      return []
    }
    const choices: AgentPickerChoice[] = list
      .filter(({ ready, key }) => ready || key === pickedKey)
      .map((contact, index) => {
        const listed = index < LISTED || contact.key === pickedKey
        return {
          id: contact.key,
          label: contact.name,
          searchDetail:
            contact.kind === 'group'
              ? t('agentPicker.contactGroup', 'Bot group')
              : t('agentPicker.contactBot', 'Bot'),
          icon: <ContactPicture contact={contact} />,
          checked: contact.key === pickedKey,
          leading: listed,
          searchOnly: !listed,
          onSelect: () => onPick(contact)
        }
      })
    if (pickedKey && pickedName && !choices.some((choice) => choice.checked)) {
      choices.unshift({
        id: pickedKey,
        label: pickedName,
        icon: <ContactPicture contact={undefined} />,
        checked: true,
        leading: true,
        onSelect: () => onPick(null)
      })
    }
    return choices
  }, [offered, list, pickedKey, pickedName, onPick, t])
}
