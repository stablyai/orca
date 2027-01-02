import { pluginOfficialPacksLabel } from '../../plugins/presentation/plugin-official-label'
import { Download, ExternalLink } from 'lucide-react'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { PluginLanguagePackRegistration } from '#shared/plugins/artifacts/plugin-language-pack-artifact'
import {
  availableCatalogPacks,
  languageNames,
  packPublisher,
  sharedLanguageNames,
  type CatalogLanguagePack
} from '@/components/languages/language-pack-options'
import type { Translate } from '@/i18n/use-translate'
import type {
  SettingsSearchableSelectGroup,
  SettingsSearchableSelectOption
} from '../form-controls/SettingsSearchableSelect'

const COMMUNITY_TRANSLATIONS_URL = 'https://orca.dev/plugins?kind=translations'

/** Prefix for a catalog pack's dropdown value: choosing it installs, not switches. */
export const INSTALL_LANGUAGE_VALUE_PREFIX = 'install-language:'

type CommunityEntry = {
  id: string
  locale: string
  publisher: string
  official: boolean
  installable: CatalogLanguagePack | null
}

/** Built-ins, then installed and installable community packs; no loading row, so the menu never grows. */
export function languageDropdownGroups({
  builtIns,
  installed,
  catalog,
  t
}: {
  builtIns: readonly SettingsSearchableSelectOption[]
  installed: readonly PluginLanguagePackRegistration[]
  /** Catalog packs once loaded; empty while loading, after a failure, or when installs are off. */
  catalog: readonly CatalogLanguagePack[]
  searching?: boolean
  t: Translate
}): SettingsSearchableSelectGroup[] {
  const available = availableCatalogPacks(installed, catalog)
  const entries: CommunityEntry[] = [
    ...installed.map((pack) => ({
      id: pack.id,
      locale: pack.locale,
      publisher: packPublisher(pack),
      official: pack.official === true,
      installable: null
    })),
    ...available.map((pack) => ({
      id: pack.id,
      locale: pack.locale,
      publisher: packPublisher(pack),
      official: pack.listing.official === true,
      installable: pack
    }))
  ].sort(
    (a, b) =>
      Number(a.installable !== null) - Number(b.installable !== null) ||
      languageNames(a.locale).native.localeCompare(languageNames(b.locale).native)
  )
  const sharedNames = sharedLanguageNames(entries)
  const options = entries.map((entry): SettingsSearchableSelectOption => {
    const names = languageNames(entry.locale)
    const byPublisher =
      !entry.official && sharedNames.has(names.native)
        ? t('languages.byPublisher', 'by {{publisher}}', { publisher: entry.publisher })
        : null
    return {
      value: entry.installable ? `${INSTALL_LANGUAGE_VALUE_PREFIX}${entry.id}` : entry.id,
      label: names.native,
      lang: entry.locale,
      keywords: [
        names.english,
        entry.locale,
        entry.publisher,
        ...(entry.official ? [t('languages.orcaOfficial', 'Orca official')] : [])
      ],
      detail:
        byPublisher || entry.installable ? (
          <span className="flex items-center gap-2">
            {byPublisher}
            {entry.installable ? (
              <span className="flex items-center gap-1">
                <Download className="size-3" />
                {t('languages.get', 'Get')}
              </span>
            ) : null}
          </span>
        ) : undefined
    }
  })
  const official = options.filter((_, index) => entries[index].official)
  const community = options.filter((_, index) => !entries[index].official)
  return [
    { key: 'built-in', options: builtIns },
    ...(official.length > 0
      ? [
          {
            key: 'official',
            heading: pluginOfficialPacksLabel(t),
            separated: true,
            options: official
          }
        ]
      : []),
    ...(community.length > 0
      ? [
          {
            key: 'community',
            heading: t('languages.community', 'Community translations'),
            separated: true,
            headingAction: {
              label: t('languages.browseOnline', 'Browse'),
              ariaLabel: t(
                'languages.browseOnlineLabel',
                'Browse community translations on orca.dev (opens in your browser)'
              ),
              icon: <ExternalLink className="size-3" />,
              onSelect: () => openAppHttpLink(COMMUNITY_TRANSLATIONS_URL, { destination: 'system' })
            },
            options: community
          }
        ]
      : [])
  ]
}
