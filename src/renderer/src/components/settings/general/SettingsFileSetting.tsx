import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import {
  SETTINGS_FILE_NAME,
  type SettingsFileStatus
} from '../../../../../shared/settings/settings-file/settings-file-types'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { Button } from '../../ui/button'
import { useEditConfigFileInOrca } from '../config-file/use-edit-config-file-in-orca'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { getSettingsFileSearchEntry } from './settings-file-search'

const MAX_LISTED_KEYS = 5

function listKeys(keys: readonly string[]): string {
  const listed = keys.slice(0, MAX_LISTED_KEYS).join(', ')
  return keys.length > MAX_LISTED_KEYS ? `${listed}, …` : listed
}

export function SettingsFileSettingView({
  status,
  onEdit
}: {
  status: SettingsFileStatus
  onEdit: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const entry = getSettingsFileSearchEntry()
  const unreadable = status.state === 'unreadable'
  const { mistake } = status
  const mistakeText = mistake?.repeatedKey
    ? t('settings.general.settingsFile.repeated', '{{key}} is listed again on line {{line}}.', {
        key: mistake.repeatedKey,
        line: mistake.line
      })
    : mistake
      ? t('settings.general.settingsFile.mistake', 'Check the JSON near line {{line}}.', {
          line: mistake.line
        })
      : undefined
  const error = unreadable ? (mistakeText ?? status.readError) : status.writeError
  return (
    <SettingsGroup title={entry.title}>
      <SearchableSetting {...entry} id={entry.targetSectionId}>
        <SettingsRow
          label={SETTINGS_FILE_NAME}
          description={entry.description}
          alignTop
          control={
            <Button variant="outline" size="sm" onClick={onEdit}>
              {t('settings.general.settingsFile.edit', 'Edit file')}
            </Button>
          }
          note={
            <div className="space-y-1 text-xs text-muted-foreground">
              <p className="select-text wrap-anywhere font-mono">{status.path}</p>
              {unreadable || error ? (
                <div role="alert" className="select-text wrap-anywhere text-destructive">
                  <p>
                    {unreadable
                      ? t(
                          'settings.general.settingsFile.unreadable',
                          'Orca can’t read this file, so your last settings stay in use.'
                        )
                      : t(
                          'settings.general.settingsFile.unwritable',
                          'Orca can’t save to this file.'
                        )}
                    {status.pendingCount > 0
                      ? ` ${t(
                          'settings.general.settingsFile.pending',
                          'Changes you make here are kept on this computer.'
                        )}`
                      : null}
                  </p>
                  {error ? <p>{error}</p> : null}
                </div>
              ) : null}
              {status.invalidKeys.length > 0 ? (
                <p className="select-text wrap-anywhere text-destructive">
                  {t(
                    'settings.general.settingsFile.invalid',
                    'Not applied because the value isn’t valid: {{keys}}',
                    { keys: listKeys(status.invalidKeys) }
                  )}
                </p>
              ) : null}
              {status.ignoredKeys.length > 0 ? (
                <p className="select-text wrap-anywhere">
                  {t(
                    'settings.general.settingsFile.ignored',
                    'Can’t be set from this file: {{keys}}',
                    { keys: listKeys(status.ignoredKeys) }
                  )}
                </p>
              ) : null}
            </div>
          }
        />
      </SearchableSetting>
    </SettingsGroup>
  )
}

export function SettingsFileSetting(): React.JSX.Element | null {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  const editInOrca = useEditConfigFileInOrca()
  const [status, setStatus] = useState<SettingsFileStatus | null>(null)

  // Any settings change can be waiting for the file, and its reply also retries that write.
  useEffect(() => {
    let current = true
    const read = (): void => {
      window.api.settings
        .getFileStatus?.()
        .then((next) => current && setStatus(next))
        .catch((error: unknown) => console.error('[settings-file] Failed to read status:', error))
    }
    read()
    window.addEventListener('focus', read)
    // Reading retries a waiting write, so a change must not cause another read.
    const unsubscribe = window.api.settings.onFileStatusChanged?.(setStatus)
    return () => {
      current = false
      window.removeEventListener('focus', read)
      unsubscribe?.()
    }
  }, [settings])

  const edit = useCallback(async (): Promise<void> => {
    try {
      await editInOrca(SETTINGS_FILE_NAME, async () => {
        const next = await window.api.settings.getFileStatus?.({ create: true })
        if (!next) {
          return null
        }
        setStatus(next)
        if (next.state === 'missing') {
          throw new Error(next.writeError)
        }
        return next.path
      })
    } catch (error) {
      toast.error(t('settings.general.settingsFile.openFailed', 'Couldn’t open settings.json'), {
        description: error instanceof Error ? error.message : undefined
      })
    }
  }, [editInOrca, t])

  return status ? <SettingsFileSettingView status={status} onEdit={() => void edit()} /> : null
}
