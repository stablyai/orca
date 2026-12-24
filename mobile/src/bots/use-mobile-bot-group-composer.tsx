import { useMemo } from 'react'
import { Users } from 'lucide-react-native'
import {
  BOTS_GROUP_COMPACT_RUNTIME_CAPABILITY,
  BOTS_GROUP_INDENTED_CODE_RUNTIME_CAPABILITY
} from '../../../src/shared/bot-runtime-capabilities'
import type { Bot } from '../../../src/shared/bot-types'
import type { BotGroup } from '../../../src/shared/bots/bot-group'
import {
  botGroupDraftAudience,
  formatBotGroupAudience
} from '../../../src/shared/bots/bot-group-mentions'
import { useHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { MobileBotAvatar } from './avatars/MobileBotAvatar'
import { mobileBotAvatarSource, mobileBotGroupFaces } from './host-bot-row-facts'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useBotDraftImages } from './core/use-bot-draft-images'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

/** The group composer's `@` members, the room's faces, who the draft reaches, the one bot that would answer, and its photos. */
export function useMobileBotGroupComposer(
  group: BotGroup | undefined,
  bots: readonly Pick<Bot, 'id' | 'name' | 'avatar'>[],
  composerDraft: { key: string; text: string; edit: (change: (text: string) => string) => void },
  client: RpcClient,
  /** The host takes a post's photos; an older one takes text only. */
  takesPhotos: boolean,
  onError: (message: string) => void
) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const draft = composerDraft.text
  const { hostCapabilities } = useHostProtocolGates()
  // An older host reads a `/compact` post as words.
  const runsCompact = hostCapabilities?.includes(BOTS_GROUP_COMPACT_RUNTIME_CAPABILITY) ?? false
  // Photos upload to a member's session, as the desktop's do.
  const uploadTo = takesPhotos ? (group?.members[0]?.sessionId ?? null) : null
  const photos = useBotDraftImages({
    client,
    draftKey: composerDraft.key,
    sessionId: uploadTo,
    editText: composerDraft.edit,
    showToast: onError,
    markersInText: false
  })
  const indentedCode =
    hostCapabilities?.includes(BOTS_GROUP_INDENTED_CODE_RUNTIME_CAPABILITY) ?? false
  const room = group && !indentedCode ? { ...group, legacyMentions: true } : group
  const draftAudience = room
    ? botGroupDraftAudience(draft, room, bots, photos.images.length > 0 || !runsCompact)
    : 'invalid'
  // The one bot that would answer, whose agent the composer's commands follow.
  const recipientId =
    draftAudience !== 'invalid' && draftAudience.ids.length === 1 ? draftAudience.ids[0] : null
  const memberBots = useMemo(
    () => bots.filter((bot) => group?.members.some((member) => member.botId === bot.id)),
    [bots, group?.members]
  )
  // This computer's members, then bots on paired computers as the room saved them, as the desktop lists them.
  const roomMentions = useMemo(
    () => [
      ...[...memberBots, ...(group?.remoteMembers ?? [])].map((bot) => ({
        name: bot.name,
        icon: <MobileBotAvatar avatar={mobileBotAvatarSource(bot)} size={20} />
      })),
      { name: 'everyone', icon: <Users size={20} color={colors.textSecondary} strokeWidth={2} /> }
    ],
    [memberBots, group?.remoteMembers, colors]
  )
  // Who is in the room, for its picture.
  const faces = useMemo(() => (group ? mobileBotGroupFaces(group, bots) : []), [group, bots])
  const audience = group ? formatBotGroupAudience(draftAudience, group, bots, t) : ''
  /** Opens the photo library; undefined hides the composer's +. */
  const attachPhotos = uploadTo ? () => void photos.attach() : undefined
  const imageSource = useMemo(() => ({ client, worktreeId: '' }), [client])
  return {
    indentedCode,
    recipientId,
    roomMentions,
    faces,
    audience,
    photos,
    attachPhotos,
    imageSource
  }
}
