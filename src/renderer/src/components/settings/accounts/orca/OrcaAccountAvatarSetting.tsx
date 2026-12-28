import { useId, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { detectImageFileSignature } from '#shared/file-content/image-file-signature'
import { assertRasterImagePreviewWithinLimits } from '#shared/file-preview/raster-image-preview-limits'
import {
  beginOrcaAccountAvatarWrite,
  commitOrcaAccountAvatarWrite,
  restoreDefaultOrcaAccountAvatar
} from '@/store/slices/orca-profiles/orca-account-avatar-storage'
import { SettingsRow } from '@/components/settings/form-controls/SettingsFormControls'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

const AVATAR_TYPES = ['image/jpeg', 'image/png', 'image/webp']
const AVATAR_SIZE = 128

async function thumbnail(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const type = detectImageFileSignature(bytes)?.mimeType
  if (!type || !AVATAR_TYPES.includes(type) || (file.type && file.type !== type)) {
    throw new Error('Invalid avatar type')
  }
  assertRasterImagePreviewWithinLimits(bytes, type)
  const bitmap = await createImageBitmap(new Blob([bytes], { type }))
  try {
    const { width, height } = bitmap
    const side = Math.min(width, height)
    const canvas = document.createElement('canvas')
    canvas.width = AVATAR_SIZE
    canvas.height = AVATAR_SIZE
    const context = canvas.getContext('2d')
    if (!context) {
      throw new Error('Canvas unavailable')
    }
    context.imageSmoothingQuality = 'high'
    context.drawImage(
      bitmap,
      (width - side) / 2,
      (height - side) / 2,
      side,
      side,
      0,
      0,
      AVATAR_SIZE,
      AVATAR_SIZE
    )
    const result = canvas.toDataURL('image/png')
    if (!result.startsWith('data:image/png;base64,')) {
      throw new Error('Avatar encoding failed')
    }
    return result
  } finally {
    bitmap.close()
  }
}

export function OrcaAccountAvatarSetting({
  storageKey,
  hasAvatar,
  disabled
}: {
  storageKey: string
  hasAvatar: boolean
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const descriptionId = useId()
  const input = useRef<HTMLInputElement>(null)
  const choose = useRef<HTMLButtonElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<'size' | 'image' | 'storage' | null>(null)

  async function restoreDefault(): Promise<void> {
    try {
      if (!(await restoreDefaultOrcaAccountAvatar(storageKey))) {
        setError('storage')
        return
      }
      setError(null)
      choose.current?.focus()
    } catch {
      setError('storage')
    }
  }

  async function select(file: File): Promise<void> {
    if (file.size > 5 * 1024 * 1024) {
      setError('size')
      return
    }
    setBusy(true)
    setError(null)
    let write
    try {
      write = await beginOrcaAccountAvatarWrite(storageKey)
      if (!write) {
        setError('storage')
        setBusy(false)
        return
      }
    } catch {
      setError('storage')
      setBusy(false)
      return
    }
    let src: string
    try {
      src = await thumbnail(file)
    } catch {
      setError('image')
      setBusy(false)
      return
    }
    if (input.current) {
      try {
        if (!(await commitOrcaAccountAvatarWrite(write, src))) {
          setError('storage')
        }
      } catch {
        setError('storage')
      }
    }
    setBusy(false)
  }

  return (
    <SettingsRow
      label={t('auto.components.settings.orcaAccount.avatar', 'Profile picture')}
      descriptionId={descriptionId}
      description={t(
        'auto.components.settings.orcaAccount.avatarHint',
        'Only on this device. JPG, PNG or WebP up to 5 MB.'
      )}
      note={
        error && (
          <p role="alert" className="text-xs text-destructive">
            {error === 'size'
              ? t('auto.components.settings.orcaAccount.avatarSize', 'Choose an image up to 5 MB.')
              : error === 'image'
                ? t(
                    'auto.components.settings.orcaAccount.avatarInvalid',
                    'Cannot read this image. Try another JPG, PNG or WebP.'
                  )
                : t(
                    'auto.components.settings.orcaAccount.avatarStorage',
                    'Cannot save the picture on this device. Try again.'
                  )}
          </p>
        )
      }
      control={
        <div className="flex flex-wrap items-center gap-2" aria-busy={busy}>
          <input
            hidden
            type="file"
            ref={input}
            accept={AVATAR_TYPES.join(',')}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0]
              event.currentTarget.value = ''
              if (file && !busy && !disabled) {
                void select(file)
              }
            }}
          />
          <Button
            ref={choose}
            type="button"
            size="sm"
            variant="outline"
            aria-describedby={descriptionId}
            aria-disabled={busy}
            disabled={disabled}
            onClick={() => !busy && input.current?.click()}
          >
            {busy && <Loader2 className="size-4 animate-spin" aria-hidden />}
            {hasAvatar
              ? t('auto.components.settings.orcaAccount.avatarChange', 'Change picture')
              : t('auto.components.settings.orcaAccount.avatarChoose', 'Choose picture')}
          </Button>
          {hasAvatar && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy || disabled}
              onClick={restoreDefault}
            >
              {t('auto.components.settings.orcaAccount.avatarReset', 'Restore default')}
            </Button>
          )}
        </div>
      }
    />
  )
}
