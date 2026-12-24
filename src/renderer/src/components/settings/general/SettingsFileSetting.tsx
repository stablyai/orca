import { useCallback, useEffect, useState } from 'react'
import { Trans } from 'react-i18next'
import { toast } from 'sonner'
import {
  SETTINGS_FILE_NAME,
  type SettingsFileStatus
} from '../../../../../shared/settings/settings-file/settings-file-types'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { Button } from '../../ui/button'
import { useEditConfigFileInOrca } from '../config-file/use-edit-config-file-in-orca'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getSettingsFileSearchEntry } from './settings-file-search'

const MAX_LISTED_KEYS = 5

function listKeys(keys: readonly string[]): string {
  const listed = keys.slice(0, MAX_LISTED_KEYS).join(', ')
  return keys.length > MAX_LISTED_KEYS ? `${listed}, …` : listed
}

function formatSettingsFilePath(fullPath: string): string {
  const macHome = /^\/Users\/[^/]+(\/.*)?$/.exec(fullPath)
  if (macHome) {
    return `~${macHome[1] ?? ''}`
  }
  const linuxHome = /^\/home\/[^/]+(\/.*)?$/.exec(fullPath)
  if (linuxHome) {
    return `~${linuxHome[1] ?? ''}`
  }
  const windowsHome = /^[A-Za-z]:\\Users\\[^\\]+(\\.*)?$/.exec(fullPath)
  if (windowsHome) {
    return `~${windowsHome[1] ?? ''}`
  }
  return fullPath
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
  const hasError = unreadable || Boolean(error)
  const displayPath = formatSettingsFilePath(status.path)

  return (
    <SearchableSetting {...entry} id={entry.targetSectionId}>
      <div className="space-y-1.5 border-t border-border/60 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <p className="min-w-0 text-xs text-muted-foreground">
            <Trans
              i18n={i18n}
              defaults={t(
                'settings.general.settingsFile.footer',
                'Portable preferences are saved in <path />.'
              )}
              components={{
                path: (
                  <code
                    className="select-text wrap-anywhere font-mono text-foreground/75"
                    title={displayPath !== status.path ? status.path : undefined}
                  >
                    {displayPath}
                  </code>
                )
              }}
            />
          </p>
          <Button
            type="button"
            variant={hasError ? 'outline' : 'link-muted'}
            size={hasError ? 'xs' : 'inlineText'}
            onClick={onEdit}
          >
            {t('settings.general.settingsFile.edit', 'Edit file')}
          </Button>
        </div>
        {hasError ? (
          <div role="alert" className="space-y-0.5 text-xs text-destructive">
            <p className="select-text wrap-anywhere">
              {unreadable
                ? t(
                    'settings.general.settingsFile.unreadable',
                    'Orca can’t read this file, so your last settings stay in use.'
                  )
                : t('settings.general.settingsFile.unwritable', 'Orca can’t save to this file.')}
              {status.pendingCount > 0
                ? ` ${t(
                    'settings.general.settingsFile.pending',
                    'Changes you make here are kept on this computer.'
                  )}`
                : null}
            </p>
            {error ? <p className="select-text wrap-anywhere">{error}</p> : null}
          </div>
        ) : null}
        {status.invalidKeys.length > 0 ? (
          <p className="select-text wrap-anywhere text-xs text-destructive">
            {t(
              'settings.general.settingsFile.invalid',
              'Not applied because the value isn’t valid: {{keys}}',
              { keys: listKeys(status.invalidKeys) }
            )}
          </p>
        ) : null}
        {status.ignoredKeys.length > 0 ? (
          <p className="select-text wrap-anywhere text-xs text-muted-foreground">
            {t('settings.general.settingsFile.ignored', 'Can’t be set from this file: {{keys}}', {
              keys: listKeys(status.ignoredKeys)
            })}
          </p>
        ) : null}
      </div>
    </SearchableSetting>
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
