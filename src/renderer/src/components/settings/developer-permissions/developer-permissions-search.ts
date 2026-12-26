import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { DeveloperPermissionId } from '../../../../../shared/app-lifecycle/permissions/developer-permissions-types'

export const DEVELOPER_PERMISSIONS_OVERVIEW_ID = 'developer-permissions-overview'

export function getDeveloperPermissionSettingId(id: DeveloperPermissionId): string {
  return `developer-permissions-${id}`
}

export const getDeveloperPermissionsPaneSearchEntries = createLocalizedCatalog(() => [
  {
    targetSectionId: DEVELOPER_PERMISSIONS_OVERVIEW_ID,
    title: translate(
      'auto.components.settings.developer.permissions.search.ad085fa291',
      'Developer permissions'
    ),
    description: translate(
      'auto.components.settings.developer.permissions.search.bc8ac95310',
      'macOS permissions for terminal-launched developer tools.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.developer.permissions.search.a98aa11a9c', 'permissions'],
      ['auto.components.settings.developer.permissions.search.2270ccff3f', 'privacy'],
      ['auto.components.settings.developer.permissions.search.0c13b249e3', 'tcc'],
      ['auto.components.settings.developer.permissions.search.6db4fca386', 'macos'],
      translate(
        'auto.components.settings.developer.permissions.search.4e225e7c56',
        'developer tools'
      )
    ])
  },
  {
    targetSectionId: getDeveloperPermissionSettingId('microphone'),
    title: translate(
      'auto.components.settings.developer.permissions.search.16490ec4cd',
      'Microphone and camera'
    ),
    description: translate(
      'auto.components.settings.developer.permissions.search.6eca1636b7',
      'Allow voice, transcription, webcam, and media capture tools.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.developer.permissions.search.ed7c12bdb4', 'microphone'],
      ['auto.components.settings.developer.permissions.search.259b829b84', 'camera'],
      ['auto.components.settings.developer.permissions.search.af122938a3', 'voice'],
      ['auto.components.settings.developer.permissions.search.b192432ef0', 'audio'],
      ['auto.components.settings.developer.permissions.search.a765112513', 'video'],
      ['auto.components.settings.developer.permissions.search.f061f08b7b', 'sox'],
      ['auto.components.settings.developer.permissions.search.1e6e27b202', 'ffmpeg'],
      ['auto.components.settings.developer.permissions.search.00e954319e', 'whisper']
    ])
  },
  {
    targetSectionId: getDeveloperPermissionSettingId('screen'),
    title: translate(
      'auto.components.settings.developer.permissions.search.70ffdc218d',
      'Screen recording and accessibility'
    ),
    description: translate(
      'auto.components.settings.developer.permissions.search.2e5d98ab56',
      'Allow screenshots, screen inspection, keystrokes, and window automation.'
    ),
    keywords: searchKeywords([
      translate(
        'auto.components.settings.developer.permissions.search.3cd51d18a1',
        'screen recording'
      ),
      translate(
        'auto.components.settings.developer.permissions.search.08f8039ca9',
        'accessibility'
      ),
      ['auto.components.settings.developer.permissions.search.0a467b750e', 'screenshot'],
      ['auto.components.settings.developer.permissions.search.5610022e1e', 'automation'],
      ['auto.components.settings.developer.permissions.search.7f145a3984', 'window']
    ])
  },
  {
    title: translate(
      'auto.components.settings.developer.permissions.search.bbf543a3a1',
      'Full Disk Access'
    ),
    description: translate(
      'auto.components.settings.developer.permissions.search.05ab708ee5',
      'Open the macOS privacy pane for protected project and worktree file access.'
    ),
    keywords: searchKeywords([
      translate(
        'auto.components.settings.developer.permissions.search.c10e36cbd1',
        'full disk access'
      ),
      ['auto.components.settings.developer.permissions.search.4438f81bfa', 'documents'],
      ['auto.components.settings.developer.permissions.search.a0c19119fb', 'downloads'],
      ['auto.components.settings.developer.permissions.search.ce07159ff5', 'desktop'],
      ['auto.components.settings.developer.permissions.search.3e0131e45d', 'icloud']
    ])
  },
  {
    targetSectionId: getDeveloperPermissionSettingId('local-network'),
    title: translate(
      'auto.components.settings.developer.permissions.search.3363889768',
      'LAN, USB, and Bluetooth'
    ),
    description: translate(
      'auto.components.settings.developer.permissions.search.acad3d4743',
      'Allow device tools and LAN access used from terminal sessions.'
    ),
    keywords: searchKeywords([
      // Index both UI LAN and macOS Local Network wording through localized catalogs.
      ['auto.components.settings.developer.permissions.search.87620e6416', 'lan'],
      [
        'auto.components.settings.developer.permissions.search.fa3239cd42',
        'local network',
        { aliases: ['local-network'] }
      ],
      ['auto.components.settings.developer.permissions.search.c4a4a02ea4', 'usb'],
      ['auto.components.settings.developer.permissions.search.e3fbc48083', 'bluetooth'],
      ['auto.components.settings.developer.permissions.search.78a10b826f', 'bonjour'],
      ['auto.components.settings.developer.permissions.search.11653d3f42', 'mdns'],
      ['auto.components.settings.developer.permissions.search.6c82846f66', 'device']
    ])
  }
])
