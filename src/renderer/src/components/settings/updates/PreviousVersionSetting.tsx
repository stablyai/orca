import type React from 'react'
import { useState } from 'react'
import { toast } from 'sonner'
import { releaseOfSourceBuild } from '#shared/updater/source-build'
import { Button } from '../../ui/button'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getCheckForUpdatesSearchEntry } from './updates-search'

/** Shown while the app replaced by "Update and keep my changes" is still on disk. */
export function PreviousVersionSetting({
  forceVisible
}: {
  forceVisible: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const previousVersion = useAppStoreKey(
    'keepChangesUpdate',
    (snapshot) => snapshot?.previousVersion ?? null
  )
  const [switching, setSwitching] = useState(false)
  if (!previousVersion) {
    return null
  }
  const title = t('updates.keepChanges.previousVersion', 'Previous version')
  const description = t(
    'updates.keepChanges.previousVersionBody',
    '{{version}} is still on this Mac, without anything you changed since. Orca restarts to switch to it.',
    { version: releaseOfSourceBuild(previousVersion) }
  )
  const goBack = (): void => {
    setSwitching(true)
    void window.api.updater.keepChanges
      .act({ type: 'go-back' })
      .catch((error: unknown) =>
        toast.error(t('updates.keepChanges.switchFailed', 'Orca could not switch versions'), {
          description: readIpcErrorDetail(error)
        })
      )
      .finally(() => setSwitching(false))
  }
  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={getCheckForUpdatesSearchEntry().keywords}
      forceVisible={forceVisible}
    >
      <SettingsRow
        label={title}
        description={description}
        control={
          <Button variant="outline" size="sm" disabled={switching} onClick={goBack}>
            {t('updates.keepChanges.goBack', 'Go back')}
          </Button>
        }
      />
    </SearchableSetting>
  )
}
