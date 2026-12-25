import { useRef } from 'react'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import { BotFolderIconPopover } from './BotFolderIconPopover'
import { FolderGlyph, folderTint, type FolderAction } from './BotFolderMenu'
import type { BotFolderAppearance } from './bot-folder-action'
import { BARE_HEADING_CLASS } from '../create/new-bot-bare-fields'

/** The folder's icon and name, editable where the action changes them. */
export function BotFolderIdentityRow({
  kind,
  name,
  onNameChange,
  invalid,
  appearance,
  onAppearanceChange,
  loading,
  onLoading
}: {
  kind: FolderAction['kind']
  name: string
  onNameChange: (name: string) => void
  invalid: boolean
  appearance: BotFolderAppearance
  onAppearanceChange: (appearance: BotFolderAppearance) => void
  loading: boolean
  onLoading: (loading: boolean) => void
}) {
  const t = useTranslate()
  const nameRef = useRef<HTMLInputElement>(null)
  const fillsTile = typeof appearance.icon !== 'string' && appearance.icon.type !== 'emoji'
  const tint = typeof appearance.icon === 'string' ? folderTint(appearance.color) : undefined
  return (
    <div className="flex min-w-0 items-center gap-2.5 empty:hidden">
      {kind === 'new' && (
        <BotFolderIconPopover
          nameRef={nameRef}
          name={name}
          appearance={appearance}
          onChange={onAppearanceChange}
          loading={loading}
          onLoading={onLoading}
        />
      )}
      {(kind === 'icon' || kind === 'add') && (
        <span
          className={cn(
            'flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg',
            !fillsTile && 'bg-foreground/[0.06]'
          )}
          style={tint}
        >
          <FolderGlyph folder={appearance} className={fillsTile ? 'size-10' : 'size-5 text-2xl'} />
        </span>
      )}
      {kind === 'new' && (
        <ImeInput
          ref={nameRef}
          autoFocus
          dir="auto"
          value={name}
          aria-label={t('bots.folders.name', 'Folder name')}
          placeholder={t('bots.folders.name', 'Folder name')}
          maxLength={55}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => onNameChange(e.target.value)}
          aria-invalid={invalid}
          className={cn(BARE_HEADING_CLASS, 'ml-1.5')}
        />
      )}
      {kind === 'rename' && (
        <Input
          autoFocus
          className="h-10"
          focusFeedback="border"
          value={name}
          aria-label={t('bots.folders.name', 'Folder name')}
          placeholder={t('bots.folders.name', 'Folder name')}
          maxLength={55}
          onFocus={(e) => e.target.select()}
          onChange={(e) => onNameChange(e.target.value)}
          aria-invalid={invalid}
        />
      )}
      {kind === 'icon' && <span className="truncate text-sm font-medium">{name}</span>}
      {kind === 'add' && (
        // The description already announces the destination.
        <span aria-hidden className="flex min-w-0 flex-col">
          <span className="text-xs text-muted-foreground">
            {t('bots.folders.destination', 'Move into')}
          </span>
          <span className="truncate text-base leading-snug font-semibold" title={name}>
            {name}
          </span>
        </span>
      )}
    </div>
  )
}
