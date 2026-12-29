import { CircleUserRound, FolderSearch } from 'lucide-react'
import { Fragment, useLayoutEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useScrollEdgeFades } from '@/lib/list-interaction/use-scroll-edge-fades'
import {
  BROWSER_IMPORT_CATEGORY_ORDER,
  effectiveImportCategories,
  type BrowserImportGroup,
  type BrowserImportSourceOption
} from '@/lib/browser/cookies/browser-data-import-model'
import { browserSourceOnHost } from '@/lib/browser/cookies/browser-profile-source-label'
import type { BrowserDataImportSelection } from '#shared/browser/import/browser-data-import-types'
import { BrowserBrandIcon } from './BrowserBrandIcon'
import {
  ImportAddress,
  ImportBody,
  ImportHeader,
  ImportLabel,
  ImportNote,
  ImportPolicyNotice,
  SourceRow
} from './BrowserImportLayout'
import type { BrowserImportSources } from './use-browser-import-sources'

function categorySummary(
  policy: BrowserDataImportSelection,
  available: BrowserDataImportSelection,
  t: Translate,
  list: Intl.ListFormat
): string {
  const data = effectiveImportCategories(policy, available)
  const labels = {
    passwords: t('browser.import.kinds.passwords', 'passwords'),
    cookies: t('browser.import.kinds.cookies', 'cookies'),
    history: t('browser.import.kinds.history', 'history'),
    extensions: t('browser.import.kinds.extensions', 'extensions')
  }
  const summary = list.format(
    BROWSER_IMPORT_CATEGORY_ORDER.filter((key) => data[key]).map((key) => labels[key])
  )
  return summary
    ? summary.charAt(0).toUpperCase() + summary.slice(1)
    : t('browser.import.unavailable', 'There’s no data available to import for this profile.')
}

export function BrowserDataImportSourceSelect({
  sources,
  destination,
  initial,
  disabled,
  choose,
  locate,
  file,
  error
}: {
  sources: BrowserImportSources
  destination: string
  initial?: string
  disabled: boolean
  choose: (group: BrowserImportGroup) => void
  locate: () => void
  file: React.ReactNode
  error: string | null
}) {
  const t = useTranslate()
  const locale = useIntlLocale()
  const list = new Intl.ListFormat(locale.startsWith('en') ? 'en-GB' : locale)
  const { groups, server, api, policy, searchFailed, detectedBrowsersLoaded, remoteHostLabel } =
    sources
  const computers = [
    {
      label:
        sources.sourceMachine === 'remote' && remoteHostLabel
          ? remoteHostLabel
          : t('browser.import.onComputer', 'On this computer'),
      browsers: groups
    },
    { label: remoteHostLabel, browsers: server.groups }
  ].filter(({ browsers }) => browsers.length > 0)
  return (
    <>
      <ImportHeader
        title={t('browser.import.title', 'Import browsing data')}
        description={destination}
      />
      <ImportBody>
        {sources.blockedByPolicy ? (
          <ImportPolicyNotice />
        ) : computers.length ? (
          computers.map(({ label, browsers }) => (
            <Fragment key={label}>
              <ImportLabel>{label}</ImportLabel>
              <ul>
                {browsers.map((group) => {
                  const { profiles } = group
                  const single = profiles[0]
                  const multiple = profiles.length > 1
                  const names = profiles
                    .slice(0, profiles.length > 3 ? 2 : 3)
                    .map((option) => option.profileName)
                  if (profiles.length > 3) {
                    names.push(
                      t('browser.import.moreProfiles', '{{count}} more', {
                        count: profiles.length - 2
                      })
                    )
                  }
                  return (
                    <SourceRow
                      key={group.key}
                      icon={<BrowserBrandIcon family={group.family} className="size-5.5" />}
                      name={group.label}
                      aside={
                        multiple
                          ? t('browser.import.profilesCount', '{{count}} profiles', {
                              count: profiles.length,
                              defaultValue_one: '{{count}} profile'
                            })
                          : single.profileName
                      }
                      detail={
                        multiple
                          ? list.format(names)
                          : categorySummary(policy, single.available, t, list)
                      }
                      oneLine={multiple}
                      initial={initial === group.key}
                      disabled={disabled}
                      onChoose={() => choose(group)}
                    />
                  )
                })}
              </ul>
            </Fragment>
          ))
        ) : (
          <div
            role="status"
            className="flex items-center justify-between gap-2 px-2 text-xs text-muted-foreground"
          >
            {searchFailed
              ? t('browser.import.detectFailed', "Couldn't look for installed browsers.")
              : detectedBrowsersLoaded
                ? t('browser.import.noBrowsers', 'No supported browsers found on this device.')
                : t('browser.import.detectingBrowsers', 'Looking for installed browsers…')}
            {searchFailed && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => void sources.searchForBrowsers()}
              >
                {t('browser.import.retry', 'Retry')}
              </Button>
            )}
          </div>
        )}
        {(api || file) && (
          <>
            <ImportLabel>{t('browser.import.notListed', 'Not listed?')}</ImportLabel>
            <ul>
              {api && (
                <SourceRow
                  icon={<FolderSearch />}
                  name={t('browser.import.another', 'Another browser')}
                  detail={t(
                    'browser.import.anotherDetail',
                    'Zen, Thorium, LibreWolf and others, from a profile folder'
                  )}
                  initial={initial === 'folder'}
                  disabled={disabled}
                  onChoose={locate}
                />
              )}
              {file}
            </ul>
          </>
        )}
        {error && (
          <p className="px-2 text-xs text-destructive wrap-anywhere" role="alert">
            {error}
          </p>
        )}
      </ImportBody>
    </>
  )
}

export function DetectedProfiles({
  group,
  remoteHostLabel,
  initial,
  scrollTop,
  choose,
  back
}: {
  group: BrowserImportGroup
  remoteHostLabel: BrowserImportSources['remoteHostLabel']
  initial?: string
  scrollTop: number
  choose: (profile: BrowserImportSourceOption, top: number) => void
  back: () => void
}) {
  const t = useTranslate()
  const locale = useIntlLocale()
  const { ref: fadeRef, className: fadeClassName } = useScrollEdgeFades<HTMLDivElement>()
  const list = useRef<HTMLUListElement>(null)
  const { profiles } = group
  const twin = profiles.find((profile) => profile.duplicateName)
  const folders = profiles
    .filter((profile) => profile.profileName === twin?.profileName)
    .map((profile) => profile.directoryLabel)
  const hiddenFolder = t('browser.import.profileFolderHidden', 'Folder not shown')
  const firefox = group.family === 'firefox'
  useLayoutEffect(() => {
    const scroller = list.current?.parentElement
    if (scroller) {
      scroller.scrollTop = scrollTop
    }
  }, [scrollTop])
  return (
    <>
      <ImportHeader
        title={browserSourceOnHost(
          group.label,
          profiles[0].machine === 'remote',
          remoteHostLabel,
          t
        )}
        description={t('browser.import.chooseProfile', 'Choose one of {{count}} profiles.', {
          count: profiles.length
        })}
        back={back}
      />
      <ImportBody>
        <div
          ref={fadeRef}
          className={cn('scrollbar-sleek -mr-2.5 max-h-76 overflow-y-auto pr-2.5', fadeClassName)}
        >
          <ul ref={list} aria-label={t('browser.import.profiles', 'Profiles')}>
            {profiles.map((profile, i) => (
              <SourceRow
                key={profile.key}
                icon={<CircleUserRound />}
                compact
                name={profile.profileName}
                aside={profile.directoryLabel ?? hiddenFolder}
                initial={initial ? profile.key === initial : i === 0}
                onChoose={() => choose(profile, list.current?.parentElement?.scrollTop ?? 0)}
              />
            ))}
          </ul>
        </div>
        {twin && folders.every((folder) => folder !== undefined) && (
          <ImportNote icon={CircleUserRound}>
            {t('browser.import.whichProfile', 'Which {{name}}? Open', { name: twin.profileName })}{' '}
            <ImportAddress firefox={firefox} compact />{' '}
            {t(
              'browser.import.profileMatch',
              'in the one you want. Its {{field}} ends in {{folders}}.',
              {
                field: firefox
                  ? t('browser.import.folder.profileFolder', 'Profile Folder')
                  : t('browser.import.folder.profilePath', 'Profile Path'),
                folders: new Intl.ListFormat(locale, { type: 'disjunction' }).format(folders)
              }
            )}
          </ImportNote>
        )}
      </ImportBody>
    </>
  )
}
