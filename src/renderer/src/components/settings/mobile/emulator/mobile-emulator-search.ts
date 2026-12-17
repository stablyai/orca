import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'

export const MOBILE_EMULATOR_SETTING_ANCHORS = {
  availability: 'mobile-emulator-availability',
  opening: 'mobile-emulator-opening',
  agentControl: 'mobile-emulator-agent-control',
  androidClipboard: 'mobile-emulator-android-clipboard',
  iosClipboard: 'mobile-emulator-ios-clipboard'
} as const

export const getMobileEmulatorSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate(
      'auto.components.settings.mobile.emulator.search.f8468700d1',
      'Mobile emulator'
    ),
    description: translate(
      'auto.components.settings.mobile.emulator.search.9595354cff',
      'Configure mobile emulator support for Orca and coding agents.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.mobile.emulator.search.25159de808',
        'mobile emulator'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.mobile.emulator.search.c5eca29310',
        'ios simulator'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.mobile.emulator.search.2d67f708ce',
        'simulator'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.mobile.emulator.search.6b6407dc1f',
        'emulator'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.mobile.emulator.search.49727355a3',
        'iphone'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.mobile.emulator.search.bec7231663',
        'ipad'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.mobile.emulator.search.7c5a8a2bee',
        'xcode'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.mobile.emulator.search.84e5706975',
        'serve-sim'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.mobile.emulator.search.d4b7833894',
        'orca cli'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.mobile.emulator.search.9353854ff3',
        'orca emulator'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.mobile.emulator.search.ac0a985873',
        'emulator skill'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.mobile.emulator.search.1ad6fb6230',
        'default device'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.mobile.emulator.search.b8ddd13195',
        'agent emulator'
      )
    ]
  },
  {
    targetSectionId: MOBILE_EMULATOR_SETTING_ANCHORS.opening,
    title: translate(
      'auto.components.settings.mobile.emulator.search.b8c9f903eb',
      'Default emulator device'
    ),
    description: translate(
      'auto.components.settings.mobile.emulator.search.2348045036',
      'Choose which emulator device Orca opens by default.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.mobile.emulator.search.ab4814f3c5',
        'default simulator'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.mobile.emulator.search.1dc8c52ffa',
        'default iphone'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.mobile.emulator.search.ec3c4043fd',
        'default ipad'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.mobile.emulator.search.25d7bfbcd4',
        'udid'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.mobile.emulator.search.04c5f5d901',
        'device'
      )
    ]
  },
  {
    targetSectionId: MOBILE_EMULATOR_SETTING_ANCHORS.availability,
    title: translate(
      'auto.components.settings.mobile.emulator.search.de556a0911',
      'Emulator availability'
    ),
    description: translate(
      'auto.components.settings.mobile.emulator.search.ea1f51b980',
      'Check whether Xcode, simctl, serve-sim, and emulator devices are ready.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.mobile.emulator.search.42bfab45d8',
        'availability'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.mobile.emulator.search.3211e7acf9',
        'xcrun'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.mobile.emulator.search.7650063d17',
        'simctl'
      ),
      translate(
        'auto.components.settings.mobile.emulator.search.27397fe8e9',
        'xcode command line tools'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.mobile.emulator.search.8ef0f08d36',
        'runtime'
      )
    ]
  },
  {
    targetSectionId: MOBILE_EMULATOR_SETTING_ANCHORS.agentControl,
    title: translate(
      'auto.components.settings.mobile.emulator.search.0d6e7dba38',
      'Agent CLI control'
    ),
    description: translate(
      'auto.components.settings.mobile.emulator.search.2e0b45b2ba',
      'Use Orca CLI commands to list, attach, tap, and type into a mobile emulator.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.mobile.emulator.search.f8b871d655',
        'agent cli'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.mobile.emulator.search.6f728f1456',
        'emulator tap'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.mobile.emulator.search.64494f03c3',
        'emulator attach'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.mobile.emulator.search.bbe4267416',
        'emulator type'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.mobile.emulator.search.2bb2e09225',
        'mobile skill'
      )
    ]
  },
  {
    targetSectionId: MOBILE_EMULATOR_SETTING_ANCHORS.androidClipboard,
    title: translate('emulator.clipboard.label', 'Copy from Android to this computer'),
    description: translate(
      'emulator.clipboard.searchDescription',
      "Put text copied on an Android device on this computer's clipboard."
    ),
    keywords: [
      ...translateSearchKeyword('emulator.clipboard.keywordClipboard', 'clipboard'),
      ...translateSearchKeyword('emulator.clipboard.keywordCopy', 'copy'),
      ...translateSearchKeyword('emulator.clipboard.keywordAndroid', 'android')
    ]
  },
  // Only macOS renders the row, so other platforms must not offer it in search.
  ...(getShortcutPlatform() === 'darwin'
    ? [
        {
          targetSectionId: MOBILE_EMULATOR_SETTING_ANCHORS.iosClipboard,
          title: translate(
            'emulator.iosClipboard.label',
            'Copy from iOS Simulator to this computer'
          ),
          description: translate(
            'emulator.iosClipboard.searchDescription',
            "Put text copied on an iOS simulator on this computer's clipboard."
          ),
          keywords: [
            ...translateSearchKeyword('emulator.clipboard.keywordClipboard', 'clipboard'),
            ...translateSearchKeyword('emulator.clipboard.keywordCopy', 'copy'),
            ...translateSearchKeyword('emulator.iosClipboard.keywordIos', 'ios simulator')
          ]
        }
      ]
    : [])
])
