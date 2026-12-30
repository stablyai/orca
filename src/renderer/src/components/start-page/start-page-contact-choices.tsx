import type {
  StartPageComposerProps,
  StartPageContactsProps
} from '@/lib/workspace/creation/start-page-composer-props'
import { useLayoutEffect, useMemo } from 'react'
import type { AgentPickerChoice } from '@/components/agent/agent-picker-search-rows'
import { BotAvatar } from '@/components/bots/avatars/BotAvatar'
import { BotGroupFaces } from '@/components/bots/groups/BotGroupFaces'
import { BotFaceIcon } from '@/components/icons/BotFaceIcon'
import { useTranslate } from '@/i18n/use-translate'
import { botRefKey } from '@/lib/bot-hosts'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { botSettingsModelLabel } from '@/components/settings/bots/bot-settings-model-label'
import type { Bot } from '#shared/bot-types'
import { botGroupFaces } from '#shared/bots/groups/bot-group-face-layout'
import type { StartPageContact } from '@/lib/workspace/creation/start-page-contact-pick'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { focusOpenStartPage } from '@/lib/workspace/creation/start-page-field-focus'
import {
  passToStartPageProjectPicker,
  registerStartPageProjectPicker,
  type StartPageProjectShortcut
} from '@/lib/workspace/creation/start-page-project-shortcut'

const LISTED = 3

function ContactPicture({ contact }: { contact: StartPageContact | undefined }): React.JSX.Element {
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

const botRunsOn = ({ agent, launch }: Bot): AgentPickerChoice['bot'] => {
  const model = botSettingsModelLabel(agent, undefined, launch?.model)?.label
  return { runsOn: model ?? getAgentLabel(agent), usesChatDefault: !model }
}

/** Bots and groups atop the box's own agent menu; past the first three, its search or a click finds them. */
function useStartPageContactChoices(
  { offered, list, pickedKey, onPick }: StartPageContactsProps,
  pickedName?: string
): readonly AgentPickerChoice[] {
  const t = useTranslate()
  return useMemo(() => {
    if (!offered) {
      return []
    }
    const shown = list.filter(({ ready, key }) => ready || key === pickedKey)
    // One picked from further down takes the last place.
    const pickedFirst = shown.slice(0, LISTED).some(({ key }) => key === pickedKey)
    const places = pickedKey && !pickedFirst ? LISTED - 1 : LISTED
    const choices = shown.map((contact, index): AgentPickerChoice => {
      const listed = index < places || contact.key === pickedKey
      return {
        id: contact.key,
        label: contact.name,
        searchDetail:
          contact.kind === 'group'
            ? t('agentPicker.contactGroup', 'Bot group')
            : t('agentPicker.contactBot', 'Bot'),
        icon: <ContactPicture contact={contact} />,
        bot: 'bot' in contact.source ? botRunsOn(contact.source.bot) : {},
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
        bot: {},
        checked: true,
        leading: true,
        onSelect: () => onPick(null)
      })
    }
    return choices
  }, [offered, list, pickedKey, pickedName, onPick, t])
}

export function useStartPageContactPicker({
  contacts,
  contact,
  draftScopeKey,
  noProject,
  projectCount,
  disabled
}: Pick<StartPageComposerProps, 'contacts' | 'contact' | 'draftScopeKey' | 'noProject'> & {
  projectCount: number
  disabled: boolean
}) {
  const choices = useStartPageContactChoices(contacts, contact?.name)
  const pickedContact = contacts.list.find(({ key }) => key === contacts.pickedKey)
  const contactName = contact?.name
  const picture = useMemo(
    () =>
      contactName
        ? { name: contactName, picture: <ContactPicture contact={pickedContact} /> }
        : undefined,
    [contactName, pickedContact]
  )
  // A bot or group replaces the project picker, but New Chat still belongs to this draft.
  const hasContact = contact !== null
  const switchToChat = useLatestHandler((action: StartPageProjectShortcut) => {
    if (disabled || !noProject) {
      return false
    }
    if (action === 'chat') {
      noProject.onNewChat()
    } else if (action === 'chat-then-search') {
      contacts.onPick(null)
      noProject.onSelect()
      passToStartPageProjectPicker(draftScopeKey, 'search')
    } else if (contacts.remembered && (action === 'search' || action <= projectCount)) {
      contacts.onPick(null)
      passToStartPageProjectPicker(draftScopeKey, action)
    } else {
      return false
    }
    focusOpenStartPage()
    return true
  })
  useLayoutEffect(
    () => (hasContact ? registerStartPageProjectPicker(draftScopeKey, switchToChat) : undefined),
    [hasContact, draftScopeKey, switchToChat]
  )
  return { choices, picture }
}
