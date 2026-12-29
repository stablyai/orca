import type { SettingsSearchEntry } from '../search/settings-search'
import { isMacUserAgent } from '../../../app-shell/platform/user-agent-platform'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../search/settings-search-keywords'
import { getBrowserUserAgentSearchEntry } from './browser-user-agent-search'
import { getBrowserProfileScopeSearchEntry } from './profiles/browser-profile-scope-search'
import { getBrowserSitePermissionsSearchEntry } from './browser-site-permissions-search'
import {
  getBrowserLinkRoutingDescription,
  getLinkRoutingBackgroundSearchEntry,
  getLinkPlacementSearchEntry,
  getLinkRoutingModifierDescription,
  getLinkRoutingModifierTitle
} from './routing/browser-link-routing-copy'
import {
  getBrowserClientHostedRemoteDescription,
  getBrowserClientHostedRemoteTitle
} from './routing/browser-client-hosted-remote-copy'
import {
  getBrowserSshWorkspaceRoutingDescription,
  getBrowserSshWorkspaceRoutingTitle
} from './routing/browser-ssh-workspace-routing-copy'
import {
  getTerminalLinkActionSearchKeywords,
  type BrowserShortcutPlatform
} from './routing/browser-terminal-link-action-search'

export function getBrowserPaneSearchEntries(
  platform: BrowserShortcutPlatform = { isMac: isMacUserAgent() },
  t: Translate = translate
): SettingsSearchEntry[] {
  return [
    {
      title: t('auto.components.settings.browser.search.1c2aff8f82', 'Default home page'),
      description: t(
        'auto.components.settings.browser.search.a942905148',
        'Leave blank to open an empty tab.'
      ),
      keywords: searchKeywords(
        [
          ['auto.components.settings.browser.search.2d2d995c58', 'browser'],
          ['auto.components.settings.browser.search.291f480a5e', 'home'],
          ['auto.components.settings.browser.search.0dbb1eaf4e', 'homepage'],
          ['auto.components.settings.browser.search.5448f4097b', 'default'],
          ['auto.components.settings.browser.search.4fda4fb066', 'url'],
          ['auto.components.settings.browser.search.483a0eb5e0', 'new tab'],
          ['auto.components.settings.browser.search.5164c47e31', 'blank'],
          ['auto.components.settings.browser.search.4596a52cf7', 'landing']
        ],
        t
      )
    },
    {
      title: t('auto.components.settings.browser.search.5a70844e54', 'Default search engine'),
      description: t(
        'auto.components.settings.browser.search.0628d5943b',
        'Search from the address bar when you enter text instead of a URL.'
      ),
      keywords: searchKeywords(
        [
          ['auto.components.settings.browser.search.2d2d995c58', 'browser'],
          ['auto.components.settings.browser.search.16bd69cd82', 'search'],
          ['auto.components.settings.browser.search.72b4b89970', 'engine'],
          ['auto.components.settings.browser.search.8a489aab8d', 'google'],
          ['auto.components.settings.browser.search.1f8153acfb', 'duckduckgo'],
          ['auto.components.settings.browser.search.ad40e75d13', 'bing'],
          ['auto.components.settings.browser.search.e1c2a57f07', 'kagi'],
          ['auto.components.settings.browser.search.66dd641a47', 'session'],
          ['auto.components.settings.browser.search.0732ebe6fb', 'private'],
          ['auto.components.settings.browser.search.3538b3aaeb', 'token'],
          ['auto.components.settings.browser.search.8b8ed06e4b', 'omnibox'],
          ['auto.components.settings.browser.search.0bb34eacc9', 'query']
        ],
        t
      )
    },
    {
      title: t('auto.components.settings.browser.search.f6de9e25a0', 'Default zoom'),
      description: t(
        'auto.components.settings.browser.search.c3d89ed4d0',
        'Zoom level applied to newly opened browser tabs.'
      ),
      keywords: searchKeywords(
        [
          ['auto.components.settings.browser.search.2d2d995c58', 'browser'],
          ['auto.components.settings.browser.search.4a98ed195f', 'zoom'],
          ['auto.components.settings.browser.search.54f4ea55f7', 'scale'],
          ['auto.components.settings.browser.search.5448f4097b', 'default'],
          ['auto.components.settings.browser.search.726f2a8556', 'page zoom'],
          ['auto.components.settings.browser.search.483a0eb5e0', 'new tab'],
          ['settings.browser.passwords.form.site', 'Site'],
          ['auto.components.settings.browser.search.95944898e0', 'percentage']
        ],
        t
      )
    },
    {
      title: t('auto.components.settings.browser.search.f0eb09ce09', 'Link routing'),
      description: getBrowserLinkRoutingDescription(platform, undefined, t),
      keywords: [
        ...searchKeywords(
          [
            ['auto.components.settings.browser.search.2d2d995c58', 'browser'],
            ['auto.components.settings.browser.search.44d14df30d', 'preview'],
            [
              'auto.components.settings.browser.search.bea27bac4b',
              'links',
              { aliases: ['http', 'https'] }
            ],
            ['auto.components.settings.browser.search.82ba1c80ea', 'localhost'],
            ['auto.components.settings.browser.search.72c58f7792', 'webview'],
            ['auto.components.settings.browser.search.90425d313c', 'shift']
          ],
          t
        ),
        platform.isMac ? 'cmd' : 'ctrl',
        ...searchKeywords(
          [
            ['auto.components.settings.browser.search.68d1db8929', 'markdown'],
            ['auto.components.settings.browser.search.8dd4805991', 'file'],
            ['auto.components.settings.browser.search.a7a07d5415', 'editor']
          ],
          t
        )
      ]
    },
    {
      title: getLinkRoutingModifierTitle(false, t),
      description: getLinkRoutingModifierDescription(
        {
          openLinksInApp: false,
          isMac: platform.isMac
        },
        t
      ),
      keywords: [
        ...searchKeywords(
          [
            ['auto.components.settings.browser.search.2d2d995c58', 'browser'],
            ['auto.components.settings.browser.search.bea27bac4b', 'links'],
            ['auto.components.settings.browser.search.90425d313c', 'shift'],
            ['auto.components.settings.browser.search.linkRoutingModifier.routing', 'routing'],
            ['auto.components.settings.browser.search.linkRoutingModifier.modifier', 'modifier'],
            ['auto.components.settings.browser.search.linkRoutingModifier.invert', 'invert'],
            ['auto.components.settings.browser.search.linkRoutingModifier.opposite', 'opposite']
          ],
          t
        ),
        // Index the alternate live title because this entry is built with openLinksInApp false.
        getLinkRoutingModifierTitle(true, t),
        platform.isMac ? 'cmd' : 'ctrl'
      ]
    },
    {
      title: t(
        'auto.components.settings.BrowserTerminalLinkActionsSetting.titleV2',
        'File and URL link clicks'
      ),
      description: t(
        'auto.components.settings.BrowserTerminalLinkActionsSetting.descriptionV3',
        'Choose how links and file paths open in terminals and chats.'
      ),
      keywords: getTerminalLinkActionSearchKeywords(platform, t)
    },
    {
      title: t('auto.components.settings.browser.search.e2e32ba6da', 'Localhost worktree labels'),
      description: t(
        'auto.components.settings.browser.search.4e0fdf0a3f',
        'Give each worktree its own localhost URLs to distinguish tabs.'
      ),
      keywords: searchKeywords(
        [
          ['auto.components.settings.browser.search.2d2d995c58', 'browser'],
          ['auto.components.settings.browser.search.82ba1c80ea', 'localhost'],
          ['auto.components.settings.browser.search.6f5199381e', 'ports'],
          ['auto.components.settings.browser.search.8f036ea11f', 'worktree'],
          ['auto.components.settings.browser.search.c4e3bf3282', 'tabs'],
          ['auto.components.settings.browser.search.a8c55c9c91', 'favicon'],
          ['auto.components.settings.browser.search.660c1dd007', 'labels']
        ],
        t
      )
    },
    {
      title: t('auto.components.settings.browser.search.f1da035bcb', 'Session & cookies'),
      description: t(
        'auto.components.settings.browser.search.060ac1fcba',
        'Import cookies to reuse logins from Chrome, Edge or other browsers.'
      ),
      keywords: searchKeywords(
        [
          ['auto.components.settings.browser.search.8a489aab8d', 'google'],
          ['browser.googleCookieClear.signInKeyword', 'sign-in'],
          ['browser.signInImport.settingLabel', 'Suggest importing logins on sign-in pages'],
          ['auto.components.settings.browser.search.2d2d995c58', 'browser'],
          ['auto.components.settings.browser.search.29193a51d5', 'cookies'],
          ['auto.components.settings.browser.search.66dd641a47', 'session'],
          ['auto.components.settings.browser.search.2e7f951773', 'import'],
          ['auto.components.settings.browser.search.3910a41f32', 'auth'],
          ['auto.components.settings.browser.search.854ef6ce83', 'login'],
          ['auto.components.settings.browser.search.75a0d435b7', 'chrome'],
          ['auto.components.settings.browser.search.533a253deb', 'edge'],
          ['auto.components.settings.browser.search.1c1e097985', 'arc'],
          ['auto.components.settings.browser.search.7539f6336c', 'profile']
        ],
        t
      )
    },
    // Append entries because BrowserPane indexes this catalog by position.
    {
      title: getBrowserClientHostedRemoteTitle(t),
      description: getBrowserClientHostedRemoteDescription(t),
      keywords: searchKeywords(
        [
          ['auto.components.settings.browser.search.2d2d995c58', 'browser'],
          ['auto.components.settings.browser.search.clientHostedRemote.remote', 'remote'],
          ['auto.components.settings.browser.search.clientHostedRemote.client', 'client'],
          ['auto.components.settings.browser.search.clientHostedRemote.host', 'host'],
          ['settings.browser.search.hosted', 'hosted'],
          ['auto.components.settings.browser.search.clientHostedRemote.desktop', 'desktop'],
          ['auto.components.settings.browser.search.72c58f7792', 'webview'],
          ['auto.components.settings.browser.search.clientHostedRemote.placement', 'placement'],
          ['settings.browser.search.render', 'render'],
          ['settings.browser.search.stream', 'stream'],
          ['settings.browser.search.streaming', 'streaming']
        ],
        t
      )
    },
    {
      title: getBrowserSshWorkspaceRoutingTitle(t),
      description: getBrowserSshWorkspaceRoutingDescription(t),
      keywords: searchKeywords(
        [
          ['auto.components.settings.browser.search.2d2d995c58', 'browser'],
          ['auto.components.settings.browser.search.sshWorkspaceRouting.ssh', 'ssh'],
          ['auto.components.settings.browser.search.clientHostedRemote.remote', 'remote'],
          ['auto.components.settings.browser.search.sshWorkspaceRouting.proxy', 'proxy'],
          ['auto.components.settings.browser.search.sshWorkspaceRouting.tunnel', 'tunnel'],
          ['auto.components.settings.browser.search.sshWorkspaceRouting.routing', 'routing'],
          ['auto.components.settings.browser.search.clientHostedRemote.host', 'host'],
          ['auto.components.settings.browser.search.sshWorkspaceRouting.network', 'network'],
          ['settings.browser.search.egress', 'egress'],
          ['settings.browser.search.traffic', 'traffic']
        ],
        t
      )
    },
    getBrowserUserAgentSearchEntry(),
    getBrowserSitePermissionsSearchEntry(),
    getBrowserProfileScopeSearchEntry(),
    getLinkRoutingBackgroundSearchEntry(t),
    getLinkPlacementSearchEntry(t),
    {
      title: t('settings.browser.fullUrl.title', 'Always show full URL'),
      description: t(
        'settings.browser.fullUrl.description',
        'Keep the address bar URL scheme visible even when the field is not focused.'
      ),
      keywords: searchKeywords(
        [
          ['auto.components.settings.browser.search.2d2d995c58', 'browser'],
          ['auto.components.settings.browser.search.4fda4fb066', 'url'],
          ['auto.components.settings.browser.search.8b8ed06e4b', 'omnibox'],
          ['settings.browser.fullUrl.scheme', 'scheme', { aliases: ['http', 'https'] }]
        ],
        t
      )
    }
  ]
}
