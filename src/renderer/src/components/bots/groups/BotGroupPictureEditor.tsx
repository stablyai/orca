import { useRef, useState } from 'react'
import { ImageUp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { overPairedConnection } from '@/lib/bot-avatar-rpc'
import { botTarget } from '@/lib/bot-hosts'
import { pairedHostAvatarPng } from '@/lib/bots/avatars/bot-avatar-upload'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { BOTS_GROUP_AVATAR_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { BotAvatarTile } from '../avatars/BotAvatar'
import { BOT_AVATAR_ACCEPT } from '../avatars/bot-avatar-intake'
import { useIntakeErrorMessage } from '../avatars/BotPictureIntakeLine'
import { useBotAvatarIntakeHost, useBotAvatarIntakeState } from '../avatars/use-bot-avatar-intake'
import { BotGroupFaceCluster } from './BotGroupFaceCluster'
import { BotGroupPicture } from './BotGroupFaces'

export function useGroupPicture(group: BotGroup | undefined, saving: boolean) {
  const paired = group && overPairedConnection(group)
  const capability = useStructuredAgentSessionHostCapabilityState(
    paired ? botTarget(group) : null,
    BOTS_GROUP_AVATAR_RUNTIME_CAPABILITY,
    true
  )
  const enabled = !paired || capability === 'supported'
  const [png, setPng] = useState<string | null>()
  const intake = useBotAvatarIntakeState({
    onPicture: setPng,
    undoable: false,
    disabled: saving || !enabled
  })
  const changed = png !== undefined
  return {
    enabled,
    png,
    intake,
    changed,
    reading: intake.reading || (changed && !enabled),
    clear: () => {
      intake.dismiss()
      setPng(group?.avatar ? null : undefined)
    },
    fields: async (roster: object) => {
      if (png === undefined) {
        return {}
      }
      // A combined member and picture edit still has to fit one paired request.
      const avatarPng =
        png && paired
          ? await pairedHostAvatarPng(png, new TextEncoder().encode(JSON.stringify(roster)).length)
          : png
      return { avatarPng }
    }
  }
}

export function BotGroupPictureEditor({
  group,
  members,
  picture,
  saving
}: {
  group: BotGroup
  members: readonly Bot[]
  picture: ReturnType<typeof useGroupPicture>
  saving: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const errorMessage = useIntakeErrorMessage()
  const root = useRef<HTMLDivElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const { png, intake, enabled } = picture
  useBotAvatarIntakeHost(root, intake, enabled && !saving)
  const custom = png === undefined ? group.avatar : png
  const portraits = <BotGroupFaceCluster members={members} />
  const size = 'size-21 rounded-full'
  return (
    <div ref={root} className="flex min-h-32 flex-col items-center justify-center gap-2">
      {png ? (
        <BotAvatarTile className={size} src={`data:image/png;base64,${png}`} fallback={null} />
      ) : custom ? (
        <BotGroupPicture className={size} group={group}>
          {portraits}
        </BotGroupPicture>
      ) : (
        portraits
      )}
      {enabled && (
        <div className="flex flex-wrap items-center justify-center gap-1">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={saving}
            onClick={() => file.current?.click()}
          >
            <ImageUp className="size-3.5" />
            {intake.line.kind === 'drop'
              ? t('bots.avatar.intake.drop', 'Drop to use')
              : custom
                ? t('bots.new.changePicture', 'Change picture')
                : t('bots.new.upload', 'Upload')}
          </Button>
          <input
            type="file"
            ref={file}
            className="hidden"
            accept={BOT_AVATAR_ACCEPT}
            onChange={(event) => {
              const source = event.currentTarget.files?.[0]
              event.currentTarget.value = ''
              if (source) {
                intake.take(source)
              }
            }}
          />
          {custom && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={saving}
              onClick={picture.clear}
            >
              {t('bots.groups.removePicture', 'Remove picture')}
            </Button>
          )}
        </div>
      )}
      {intake.line.kind === 'error' && (
        <p role="alert" className="text-xs text-destructive">
          {errorMessage(intake.line.error)}
        </p>
      )}
    </div>
  )
}
