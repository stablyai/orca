import { useMemo } from 'react'
import { Plus } from 'lucide-react'
import type { AgentPickerChoice } from '@/components/agent/agent-picker-search-rows'
import { BotAvatar } from '@/components/bots/avatars/BotAvatar'
import { BotGroupFaces } from '@/components/bots/groups/BotGroupFaces'
import { openBotTemplates } from '@/components/bots/templates/bot-templates-open'
import { BotFaceIcon } from '@/components/icons/BotFaceIcon'
import { useTranslate } from '@/i18n/use-translate'
import { botRefKey } from '@/lib/bot-hosts'
import { botGroupFaces } from '#shared/bots/groups/bot-group-face-layout'
import type { StartPageContact } from './use-start-page-contacts'

const LISTED = 3

export type StartPageContactsProps = {
  /** Bots can be chatted with from here at all. */
  offered: boolean
  list: readonly StartPageContact[]
  pickedKey: string | null
  onPick: (contact: StartPageContact | null) => void
}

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

/** Bots and groups atop the box's own agent menu; past the first few, its search finds them. */
export function useStartPageContactChoices({
  offered,
  list,
  pickedKey,
  onPick
}: StartPageContactsProps): readonly AgentPickerChoice[] {
  const t = useTranslate()
  return useMemo(() => {
    if (!offered) {
      return []
    }
    if (list.length === 0) {
      return [
        {
          id: 'new-bot',
          label: t('startPage.newBot', 'New bot…'),
          icon: <Plus className="size-4" />,
          onSelect: () => openBotTemplates()
        }
      ]
    }
    return list
      .filter(({ ready }) => ready)
      .map((contact, index) => {
        const listed = index < LISTED || contact.key === pickedKey
        return {
          id: contact.key,
          label: contact.name,
          icon: <ContactPicture contact={contact} />,
          checked: contact.key === pickedKey,
          leading: listed,
          searchOnly: !listed,
          onSelect: () => onPick(contact)
        }
      })
  }, [offered, list, pickedKey, onPick, t])
}
