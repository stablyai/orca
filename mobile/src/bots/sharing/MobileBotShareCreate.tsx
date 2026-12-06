// New bot from a reviewed link: New bot's picture, name, computer and agent, plus the permission (Ask, picked
// for bots made from a link) and the review's tool ticks. Create writes the reviewed version whole.
import { useState, type ReactElement, type ReactNode } from 'react'
import { isBotMascotId, mascotAvatar, randomMascotAvatar } from '../../../../src/shared/bot-avatar'
import { BOT_NAME_MAX_LENGTH, type BotAgent } from '../../../../src/shared/bot-types'
import { freeBotName } from '../../../../src/shared/bots/bot-template-view'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { ChoiceRows } from '../../host-screen/workspace-options/workspace-option-rows'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { triggerError, triggerSuccess } from '../../platform/haptics/haptics'
import { SettingsNote } from '../../settings/settings-screen-frame'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { botCreate } from '../bot-sheet-operations'
import type { ListedBot, PhoneBot } from '../host-bots-operations'
import { mobileBotAvatarSource } from '../host-bot-row-facts'
import { NewBotPicture } from '../MobileNewBotPickers'
import { ListRow } from '../../ui/components/ListRow'
import { ListSection } from '../../ui/components/ListSection'
import { TextField } from '../../ui/components/TextField'
import { View } from '../../ui/primitives'
import { botShareErrorMessage } from './bot-share-copy'
import { botShareMoved, type PhoneShareReview } from './bot-share-receive-operations'
import { ReviewToolTicks } from './MobileBotShareReview'
import { reviewAvatar } from './bot-share-review-avatar'
import { shareListTitle } from './mobile-share-pages'

type SharedBotPermission = 'ask' | 'full-access' | 'chats'

/** What the owner changed on New bot; kept above the drawer, which unmounts under a picker. */
export type ShareCreateDraft = {
  name: string | null
  /** A shuffled mascot; null keeps the shared picture. */
  avatar: string | null
  /** Shown and sent while the link has no picture or mascot to keep, so the host never picks one unseen. */
  blankMascot: string
  permission: SharedBotPermission
  /** Create is out; kept here too, so a picker opened meanwhile can't send a second one. */
  creating: boolean
}

export function newShareCreateDraft(): ShareCreateDraft {
  return {
    name: null,
    avatar: null,
    blankMascot: randomMascotAvatar(null),
    permission: 'ask',
    creating: false
  }
}
export function MobileBotShareCreate(props: {
  review: PhoneShareReview
  toolIds: string[]
  setToolIds: (ids: string[]) => void
  draft: ShareCreateDraft
  setDraft: (update: (draft: ShareCreateDraft) => ShareCreateDraft) => void
  permissionsOpen: boolean
  setPermissionsOpen: (open: boolean) => void
  client: RpcClient | null
  bots: readonly ListedBot[]
  agent: BotAgent
  pickerRows: readonly ReactElement[]
  pickerNote: ReactNode
  ready: boolean
  onBack: () => void
  onMoved: (why: 'updated' | 'stopped' | 'expired') => void
  onCreated: (bot: PhoneBot) => void
}) {
  const t = useMobileTranslation()
  const { review } = props
  const { avatar, permission } = props.draft
  const setName = (name: string) => props.setDraft((draft) => ({ ...draft, name }))
  const setAvatar = (next: string) => props.setDraft((draft) => ({ ...draft, avatar: next }))
  const setPermission = (next: SharedBotPermission) =>
    props.setDraft((draft) => ({ ...draft, permission: next }))
  const name =
    props.draft.name ??
    freeBotName(
      review.bot.name,
      props.bots.map((bot) => bot.name)
    )
  const sharedMascot = review.bot.avatar?.mascot
  const sharedMascotAvatar =
    sharedMascot && isBotMascotId(sharedMascot) ? mascotAvatar(sharedMascot) : null
  // The shared picture until the owner shuffles to another mascot; shuffling back to the shared one
  // keeps the shared picture, an uploaded image included.
  const chosen =
    avatar ?? (review.avatarDataUrl || sharedMascotAvatar ? null : props.draft.blankMascot)
  const keepsShared = !chosen || chosen === sharedMascotAvatar
  const { creating } = props.draft
  const setCreating = (next: boolean) => props.setDraft((draft) => ({ ...draft, creating: next }))
  const [error, setError] = useState<string | null>(null)
  const trimmed = name.trim()
  const canCreate = trimmed.length > 0 && props.ready && props.client !== null && !creating

  const create = async () => {
    if (!canCreate || !props.client) {
      return
    }
    setCreating(true)
    setError(null)
    // Create writes a shared image itself; the shared mascot gets its shared look from the host.
    const picked = keepsShared ? (review.avatarDataUrl ? null : sharedMascotAvatar) : chosen
    try {
      const { bot } = botCreate.interpret(
        await botCreate.request(props.client, {
          name: trimmed,
          agent: props.agent,
          ...(permission === 'chats' ? {} : { permissionMode: permission }),
          ...(picked ? { avatar: picked } : {}),
          fromShare: { reviewId: review.reviewId, toolIds: props.toolIds }
        })
      )
      triggerSuccess()
      props.onCreated(bot)
    } catch (cause) {
      setCreating(false)
      const moved = botShareMoved(cause)
      if (moved) {
        props.onMoved(moved)
        return
      }
      triggerError()
      setError(botShareErrorMessage(cause))
    }
  }

  const options: { id: SharedBotPermission; label: string; description: string }[] = [
    {
      id: 'ask',
      label: t('bots.share.receive.ask', 'Ask for approval'),
      description: t('bots.share.receive.askDetail', 'Picked for bots made from a link')
    },
    {
      id: 'full-access',
      label: t('bots.share.receive.full', 'Full access'),
      description: t('bots.share.receive.fullDetail', 'Runs commands without asking')
    },
    {
      id: 'chats',
      label: t('bots.settings.sameAsChats', 'Same as chats'),
      description: t('bots.share.receive.chatsDetail', 'Starts from your chat permission setting')
    }
  ]
  if (props.permissionsOpen) {
    return (
      <>
        <SheetHeader
          title={t('bots.settings.permissions', 'Permissions')}
          onBack={{
            label: t('bots.new.title', 'New bot'),
            onPress: () => props.setPermissionsOpen(false)
          }}
        />
        <ChoiceRows
          choices={options}
          selected={permission}
          onSelect={(id) => {
            setPermission(id)
            props.setPermissionsOpen(false)
          }}
        />
      </>
    )
  }
  const picture = keepsShared
    ? reviewAvatar(review)
    : mobileBotAvatarSource({ name, avatar: chosen })
  return (
    <>
      <SheetHeader
        title={t('bots.new.title', 'New bot')}
        subtitle={
          review.publisher
            ? t('bots.share.receive.origin', 'From {{who}}’s link', { who: review.publisher })
            : t('bots.share.receive.originAnonymous', 'From a shared link')
        }
        onBack={{ label: t('bots.share.receive.sharedBot', 'Shared bot'), onPress: props.onBack }}
        trailing={{
          label: t('bots.new.create', 'Create'),
          onPress: () => void create(),
          disabled: !canCreate,
          busy: creating
        }}
      />
      <View className="items-center pt-2 pb-4">
        <NewBotPicture
          avatar={picture}
          onShuffle={() => setAvatar(randomMascotAvatar(chosen ?? sharedMascotAvatar))}
        />
      </View>
      <TextField
        label={t('bots.picture.nameLabel', 'Bot name')}
        value={name}
        onChangeText={setName}
        placeholder={t('bots.new.namePlaceholder', 'Name your bot')}
        maxLength={BOT_NAME_MAX_LENGTH}
        autoCorrect={false}
        returnKeyType="done"
        onSubmitEditing={() => void create()}
      />
      <View className="-mx-4">
        <ListSection>
          {props.pickerRows}
          <ListRow
            key="permissions"
            title={t('bots.settings.permissions', 'Permissions')}
            value={options.find((option) => option.id === permission)?.label || undefined}
            navigates
            onPress={() => props.setPermissionsOpen(true)}
          />
        </ListSection>
      </View>
      {props.pickerNote}
      {error ? <SettingsNote error>{error}</SettingsNote> : null}
      {review.bot.tools.length > 0 ? (
        <ReviewToolTicks
          review={review}
          toolIds={props.toolIds}
          setToolIds={props.setToolIds}
          title={shareListTitle('tools', t)}
        />
      ) : null}
    </>
  )
}
