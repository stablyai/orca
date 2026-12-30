// Bot settings: the pictures the bot's item titles show for `:name:`, added and removed here.
import { useRef, useState } from 'react'
import { ImageOff, Sticker } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { addBotEmoji, removeBotEmoji } from '@/lib/bots/bot-emoji-rpc'
import type { Bot } from '#shared/bot-types'
import {
  BOT_CUSTOM_EMOJI_MAX_BYTES,
  BOT_CUSTOM_EMOJI_MAX_COUNT,
  BOT_CUSTOM_EMOJI_MAX_SIDE
} from '#shared/bots/emoji/bot-custom-emoji'
import { RemoveButton } from '../../settings/bots/BotSkillRowParts'
import { botErrorMessage } from '../core/bot-presentation'
import { BotEmojiImage } from '../emoji/BotEmojiText'
import { SettingsInsetGroup, SettingsInsetRow } from './BotSettingsRows'

/** `In Review.png` offers `in_review`. */
function nameFromFile(file: File): string {
  return file.name
    .replace(/\.[^.]*$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^[_-]+|_+$/g, '')
    .slice(0, 32)
}

export function BotEmojiPage({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const emoji = bot.customEmoji ?? []
  const nameLabel = t('bots.settingsView.emoji.name', 'Emoji name')
  const save = (work: Promise<void>): void => {
    setSaving(true)
    void work
      .catch((error: unknown) => toast.error(botErrorMessage(error)))
      .finally(() => setSaving(false))
  }
  return (
    <SettingsInsetGroup
      foot={t(
        'bots.settingsView.emoji.foot',
        'Write :name: in an item title to show its picture. PNG, GIF, JPEG or WebP, up to {{side}} × {{side}} pixels and {{size}} KB, {{count}} at most. Phones, notifications and other apps show the name.',
        {
          side: BOT_CUSTOM_EMOJI_MAX_SIDE,
          size: BOT_CUSTOM_EMOJI_MAX_BYTES / 1024,
          count: BOT_CUSTOM_EMOJI_MAX_COUNT
        }
      )}
    >
      {emoji.map((entry) => (
        <SettingsInsetRow
          key={entry.name}
          icon={
            <BotEmojiImage
              bot={bot}
              emoji={entry}
              fallback={<ImageOff />}
              className="size-4 align-middle"
            />
          }
          title={`:${entry.name}:`}
          end={<RemoveButton onRemove={() => save(removeBotEmoji(bot, entry.name))} />}
        />
      ))}
      <SettingsInsetRow
        icon={<Sticker />}
        title={
          <Input
            density="compact"
            value={name}
            aria-label={nameLabel}
            placeholder={nameLabel}
            onChange={(event) => setName(event.target.value)}
          />
        }
        end={
          <>
            <input
              ref={input}
              type="file"
              hidden
              accept="image/png,image/gif,image/jpeg,image/webp"
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file) {
                  const typed = name.trim().replace(/^:|:$/g, '').toLowerCase()
                  save(
                    addBotEmoji(bot, typed || nameFromFile(file), file).then(() =>
                      setName((now) => (now === name ? '' : now))
                    )
                  )
                }
              }}
            />
            <Button
              variant="outline"
              size="xs"
              disabled={saving}
              onClick={() => input.current?.click()}
            >
              {t('bots.settingsView.emoji.add', 'Add picture…')}
            </Button>
          </>
        }
      />
    </SettingsInsetGroup>
  )
}
