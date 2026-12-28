import { useRef } from 'react'
import { Plus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { BOT_AVATAR_POSES, type BotAvatarPose } from '#shared/bot-avatar'
import { useBotPictureSrc } from './bot-avatar-motion'
import { BOT_AVATAR_ACCEPT, type BotAvatarUpload } from './bot-avatar-intake'
import type { BotAvatarIntake } from './use-bot-avatar-intake'

type PosesProps = { upload: BotAvatarUpload; intake: BotAvatarIntake }

/** An animation for each thing the bot does; at rest it keeps the still. */
export function BotPicturePoses({ upload, intake }: PosesProps): React.JSX.Element {
  const t = useTranslate()
  const labels = {
    working: t('bots.avatar.poses.working', 'Working'),
    needsYou: t('bots.avatar.poses.needsYou', 'Needs you'),
    done: t('bots.avatar.poses.done', 'Done')
  }
  return (
    <div
      role="group"
      aria-label={t('bots.avatar.poses.label', 'Animations')}
      className="flex flex-wrap items-center justify-center gap-1"
    >
      {BOT_AVATAR_POSES.map((pose) => (
        <BotPicturePose
          key={pose}
          pose={pose}
          label={labels[pose]}
          upload={upload}
          intake={intake}
        />
      ))}
    </div>
  )
}

function BotPicturePose({
  pose,
  label,
  upload,
  intake
}: PosesProps & { pose: BotAvatarPose; label: string }): React.JSX.Element {
  const t = useTranslate()
  const fileRef = useRef<HTMLInputElement>(null)
  const src = useBotPictureSrc(null, upload.variants, pose)
  const added = Boolean(upload.variants?.[pose])
  return (
    <div className="flex items-center">
      <Button
        type="button"
        variant="disclosure"
        size="xs"
        aria-label={
          added
            ? t('bots.avatar.poses.change', 'Change the {{state}} animation', { state: label })
            : t('bots.avatar.poses.add', 'Add a {{state}} animation', { state: label })
        }
        onClick={() => fileRef.current?.click()}
      >
        {src ? <img src={src} alt="" className="size-5 rounded object-cover" /> : null}
        {added ? null : <Plus />}
        {label}
      </Button>
      {added ? (
        <Button
          type="button"
          variant="disclosure"
          size="icon-xs"
          aria-label={t('bots.avatar.poses.remove', 'Remove the {{state}} animation', {
            state: label
          })}
          onClick={() => intake.removePose({ upload, pose })}
        >
          <X />
        </Button>
      ) : null}
      <input
        ref={fileRef}
        type="file"
        accept={BOT_AVATAR_ACCEPT}
        className="hidden"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file) {
            intake.take(file, { upload, pose })
          }
        }}
      />
    </div>
  )
}
