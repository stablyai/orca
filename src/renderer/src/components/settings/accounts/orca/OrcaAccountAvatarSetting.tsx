import { useId, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { detectImageFileSignature } from '#shared/file-content/image-file-signature'
import { assertRasterImagePreviewWithinLimits } from '#shared/file-preview/raster-image-preview-limits'
import { ACCOUNT_AVATAR_SIZE as AVATAR_SIZE } from '#shared/orca-profiles/account-avatar'
import { refreshAccountAvatar } from '@/store/slices/orca-profiles/orca-account-avatar-storage'
import { SettingsRow } from '@/components/settings/form-controls/SettingsFormControls'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

const AVATAR_TYPES = ['image/jpeg', 'image/png', 'image/webp']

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
  version,
  hasAvatar,
  disabled
}: {
  version: string
  hasAvatar: boolean
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const descriptionId = useId()
  const input = useRef<HTMLInputElement>(null)
  const choose = useRef<HTMLButtonElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<'size' | 'image' | 'storage' | null>(null)

  const selectedVersion = useRef<string | null>(null)

  async function restoreDefault(): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      if (!(await window.api.orcaProfiles.resetAvatar(version))) {
        setError('storage')
        void refreshAccountAvatar()
        return
      }
      choose.current?.focus()
    } catch {
      setError('storage')
    } finally {
      setBusy(false)
    }
  }

  async function select(file: File, expected: string): Promise<void> {
    if (file.size > 5 * 1024 * 1024) {
      setError('size')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const id = await window.api.orcaProfiles.beginAvatar(expected)
      if (!id) {
        setError('storage')
        void refreshAccountAvatar()
        return
      }
      let src: string
      try {
        src = await thumbnail(file)
      } catch {
        setError('image')
        return
      }
      if (input.current && !(await window.api.orcaProfiles.saveAvatar(id, src))) {
        setError('storage')
        void refreshAccountAvatar()
      }
    } catch {
      setError('storage')
    } finally {
      setBusy(false)
    }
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
              const expected = selectedVersion.current
              selectedVersion.current = null
              if (file && expected && !busy && !disabled) {
                void select(file, expected)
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
            onClick={() => {
              if (!busy) {
                selectedVersion.current = version
                input.current?.click()
              }
            }}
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
