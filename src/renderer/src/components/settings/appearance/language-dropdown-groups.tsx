import { Download, ExternalLink } from 'lucide-react'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { PluginLanguagePackRegistration } from '../../../../../shared/plugins/artifacts/plugin-language-pack-artifact'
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
  searching = false,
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
      official: false,
      installable: null
    })),
    ...available.map((pack) => ({
      id: pack.id,
      locale: pack.locale,
      publisher: packPublisher(pack),
      official: pack.listing.official,
      installable: pack
    }))
  ].sort(
    (a, b) =>
      (searching ? Number(b.official) - Number(a.official) : 0) ||
      languageNames(a.locale).native.localeCompare(languageNames(b.locale).native)
  )
  const sharedNames = sharedLanguageNames(entries)
  const community: SettingsSearchableSelectOption[] = entries.map((entry) => {
    const names = languageNames(entry.locale)
    const byPublisher = entry.official
      ? t('languages.orcaOfficial', 'Orca official')
      : sharedNames.has(names.native)
        ? t('languages.byPublisher', 'by {{publisher}}', { publisher: entry.publisher })
        : null
    return {
      value: entry.installable ? `${INSTALL_LANGUAGE_VALUE_PREFIX}${entry.id}` : entry.id,
      label: names.native,
      lang: entry.locale,
      keywords: [names.english, entry.locale, entry.publisher],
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
  return [
    { key: 'built-in', options: builtIns },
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
