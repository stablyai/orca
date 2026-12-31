import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { ArrowRight, CircleUserRound } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BrowserImportSourceOption } from '@/lib/browser/cookies/browser-data-import-model'
import type { BrowserImportFolderCounts } from '#shared/browser/import/browser-data-import-types'
import {
  ImportAddress,
  ImportBody,
  ImportHeader,
  ImportLabel,
  SourceRow
} from './BrowserImportLayout'
import { folderSource, type ImportFolder } from './use-browser-import-folder'

export function folderMessage(
  issue: ImportFolder['error'] | BrowserImportFolderCounts['issue'],
  t: ReturnType<typeof useTranslate>
): string | null {
  switch (issue) {
    case 'address':
      return t(
        'browser.import.folder.address',
        'Open that address in your browser, then copy the profile folder path it shows.'
      )
    case 'invalid-path':
      return t(
        'browser.import.folder.invalidPath',
        'Paste the full path, or browse for the folder.'
      )
    case 'too-many':
      return t(
        'browser.import.folder.tooMany',
        'This folder has too many items. Choose an individual profile folder.'
      )
    case 'unrecognized':
      return t(
        'browser.import.folder.notFound',
        'No profiles found. Choose a profile folder or its parent folder.'
      )
    case 'unreadable':
      return t(
        'browser.import.folder.unreadable',
        'Orca couldn’t read this profile. Check its permissions or try another folder.'
      )
    case 'empty':
      return t(
        'browser.import.folder.empty',
        'No compatible history or extensions found in this profile.'
      )
    case 'locked':
      return t(
        'browser.import.folder.locked',
        'History is in use. Quit the other browser and try again.'
      )
    case 'expired':
      return t('browser.import.folder.expired', 'Choose the profile folder again to continue.')
    case 'history-too-large':
      return t(
        'browser.import.folder.historyLimit',
        'This profile’s history exceeds the 1 GB import limit.'
      )
    case 'too-many-extensions':
      return t(
        'browser.import.folder.extensionLimit',
        'This profile has too many extensions to review at once.'
      )
    case 'extensions-off':
      return t(
        'browser.import.folder.extensionsOff',
        'Turn on extensions in Browser settings to import them.'
      )
    case null:
    case undefined:
      return null
  }
}

function FolderHelp() {
  const t = useTranslate()
  return (
    <>
      <ImportLabel>{t('browser.import.folder.where', 'Where to find it')}</ImportLabel>
      <ul className="mx-2 text-[13px]">
        {[false, true].map((firefox) => (
          <li key={String(firefox)} className="border-t pt-2.5 pb-2.75 last:pb-1">
            <div className="font-medium">
              {firefox
                ? t('browser.import.folder.firefox', 'Firefox, Zen and LibreWolf')
                : t('browser.import.folder.most', 'Most browsers')}
            </div>
            <div className="mt-0.75 flex flex-wrap items-center gap-x-1.5 gap-y-1 leading-6 text-muted-foreground">
              {t('browser.import.folder.open', 'Open')}
              <ImportAddress firefox={firefox} />
              {t('browser.import.folder.andCopy', 'and copy')}
              <span className="font-medium text-foreground">
                {firefox
                  ? t('browser.import.folder.profileFolder', 'Profile Folder')
                  : t('browser.import.folder.profilePath', 'Profile Path')}
              </span>
            </div>
          </li>
        ))}
      </ul>
    </>
  )
}

type Props = {
  folder: ImportFolder
  first: boolean
  initial?: string
  file: React.ReactNode
  disabled: boolean
  select: (option: BrowserImportSourceOption) => void
  back: () => void
}

function FolderProfiles({
  folder: { api, choice, pending: changingFolder },
  initial,
  select,
  disabled
}: Pick<Props, 'folder' | 'initial' | 'select' | 'disabled'>) {
  const t = useTranslate()
  const list = useRef<HTMLUListElement>(null)
  const [counts, setCounts] = useState<Record<string, BrowserImportFolderCounts>>({})
  useEffect(() => {
    if (!api || !choice || !list.current) {
      return
    }
    // Only inspect visible rows, one database at a time.
    const rows = new Map<Element, string>(
      Array.from(list.current.children, (row, i) => [row, choice.profiles[i].id])
    )
    const pending = new Set<Element>()
    let active = true
    let reading = false
    async function next() {
      if (reading || !api) {
        return
      }
      reading = true
      for (const row of pending) {
        if (!active) {
          return
        }
        pending.delete(row)
        observer.unobserve(row)
        const id = rows.get(row)
        if (!id) {
          continue
        }
        const preview = await api.previewFolderCounts(id).catch((): BrowserImportFolderCounts => ({
          historyCount: 0,
          extensionCount: 0,
          issue: 'unreadable'
        }))
        if (active) {
          setCounts((prev) => ({ ...prev, [id]: preview }))
        }
      }
      reading = false
    }
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          pending.add(entry.target)
        } else {
          pending.delete(entry.target)
        }
      }
      void next()
    })
    for (const row of rows.keys()) {
      observer.observe(row)
    }
    return () => {
      active = false
      observer.disconnect()
    }
  }, [api, choice])
  useLayoutEffect(() => {
    list.current?.querySelector<HTMLElement>('[data-import-focus]')?.focus()
  }, [choice])
  if (!choice) {
    return null
  }
  const focusIndex = Math.max(
    0,
    choice.profiles.findIndex((profile) => profile.id === initial)
  )
  return (
    <>
      <ImportLabel>
        {t('browser.import.folder.profilesIn', '{{count}} profiles in {{browser}}', {
          count: choice.profiles.length,
          browser: choice.browserLabel,
          defaultValue_one: '{{count}} profile in {{browser}}'
        })}
      </ImportLabel>
      <ul ref={list}>
        {choice.profiles.map((profile, index) => {
          const preview = counts[profile.id]
          const detail = preview
            ? (folderMessage(preview.issue, t) ??
              [
                t('browser.import.folder.pages', '{{count, number}} recent pages', {
                  count: preview.historyCount,
                  defaultValue_one: '{{count, number}} recent page'
                }),
                t('browser.import.folder.extensionCount', '{{count}} extensions', {
                  count: preview.extensionCount,
                  defaultValue_one: '{{count}} extension'
                })
              ].join(', '))
            : t('browser.import.folder.reading', 'Checking this profile…')
          return (
            <SourceRow
              key={profile.id}
              name={profile.name}
              aside={profile.name !== profile.directoryLabel ? profile.directoryLabel : undefined}
              icon={<CircleUserRound />}
              detail={detail}
              initial={index === focusIndex}
              disabled={disabled || Boolean(changingFolder)}
              onChoose={() => select(folderSource(choice, profile))}
            />
          )
        })}
      </ul>
    </>
  )
}

export function BrowserDataImportFolder(props: Props) {
  const { folder, first, back, disabled, select, file, initial } = props
  const { pending, choice, path, error, cancelPending } = folder
  const t = useTranslate()
  const id = useId()
  const field = useRef<HTMLInputElement>(null)
  const multiple = choice && choice.profiles.length > 1
  const message = folderMessage(error, t)
  // Detection can replace the initial folder page while a pasted path is still being checked.
  useLayoutEffect(() => cancelPending, [cancelPending])
  useLayoutEffect(() => {
    const input = field.current
    if (input && choice) {
      input.scrollLeft = input.scrollWidth
    }
    if (input && error) {
      input.focus()
    }
  }, [choice, error])
  return (
    <>
      <ImportHeader
        title={
          first
            ? t('browser.import.title', 'Import browsing data')
            : t('browser.import.another', 'Another browser')
        }
        description={
          first
            ? t(
                'browser.import.folder.none',
                'No browsers found on this computer. Point Orca to yours.'
              )
            : t('browser.import.folder.guide', 'Point Orca to the folder that holds its data.')
        }
        back={first ? undefined : back}
      />
      <ImportBody>
        <div className="px-2">
          <label htmlFor={id} className="mb-1.5 block text-[13px] font-medium">
            {t('browser.import.folder.profileLabel', 'Profile folder')}
          </label>
          <div className="flex gap-2">
            <div className="relative min-w-0 flex-1">
              <Input
                id={id}
                ref={field}
                data-import-focus={(!multiple && initial !== 'file') || undefined}
                variant="path"
                autoCapitalize="off"
                autoComplete="off"
                spellCheck={false}
                value={path}
                disabled={disabled || pending === 'browse'}
                placeholder={t('browser.import.folder.paste', 'Paste its path')}
                aria-invalid={Boolean(message)}
                aria-describedby={`${id}-hint`}
                onChange={(event) => {
                  const value = event.currentTarget.value
                  folder.edit(value)
                  if (
                    event.nativeEvent instanceof InputEvent &&
                    event.nativeEvent.inputType === 'insertFromPaste' &&
                    value.trim()
                  ) {
                    void folder.choose(value, select)
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    if (!pending) {
                      void folder.choose(path, select)
                    }
                  }
                }}
              />
              {pending ? (
                <span className="absolute top-2 right-2 flex text-muted-foreground">
                  <LoadingSpinner className="size-4" />
                </span>
              ) : path.trim() && !multiple ? (
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  className="absolute top-1 right-1 [&_svg]:size-4"
                  aria-label={t('browser.import.folder.use', 'Use this folder')}
                  disabled={disabled}
                  onClick={() => void folder.choose(path, select)}
                >
                  <ArrowRight />
                </Button>
              ) : null}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled || Boolean(pending)}
              onClick={() => void folder.choose(undefined, select)}
            >
              <span className="text-[13px]">{t('browser.import.folder.browse', 'Browse…')}</span>
            </Button>
          </div>
          <p
            id={`${id}-hint`}
            role={message ? 'alert' : undefined}
            className={cn(
              'mt-1.5 text-xs leading-4.25 wrap-anywhere',
              message ? 'text-destructive' : 'text-muted-foreground'
            )}
          >
            {message ??
              t('browser.import.folder.hint', 'A folder with several profiles works too.')}
          </p>
        </div>
        {multiple ? <FolderProfiles {...props} key={choice.profiles[0].id} /> : <FolderHelp />}
        {first && !multiple && file && (
          <>
            <ImportLabel>{t('browser.import.files.have', 'Have an export?')}</ImportLabel>
            <ul>{file}</ul>
          </>
        )}
      </ImportBody>
    </>
  )
}
