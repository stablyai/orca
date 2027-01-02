import type { BrowserPagePromptHandler } from './browser-page-prompts'
import { translate } from '@/i18n/i18n'

const formatSites = (sites: readonly string[], more: number | undefined): string =>
  more && more > 0
    ? translate('browser.cookieRefresh.toast.moreSites', '{{sites}} +{{count}} more', {
        sites: sites.join(', '),
        count: more
      })
    : sites.join(', ')

export const cookieImportPrompt: BrowserPagePromptHandler<'cookie-import'> = {
  ask: async (confirm, { action, sites, moreSiteCount, sourceLabel: source }, signal) => {
    const count = sites.length + (moreSiteCount ?? 0)
    const site = count === 1 ? sites[0] : null
    const siteList = formatSites(sites, moreSiteCount)
    const refresh = action === 'refresh'
    const title = site
      ? translate(
          'browser.cookieImport.agentPrompt.titleSingle',
          'An agent wants your {{site}} sign-in',
          { site }
        )
      : translate(
          'browser.cookieImport.agentPrompt.titleMany',
          'An agent wants sign-ins for {{count}} sites',
          { count }
        )
    const description = refresh
      ? site
        ? translate(
            'browser.cookieImport.agentPrompt.refreshSingle',
            "Refresh {{site}} cookies from {{source}} into this profile. Other sites aren't touched.",
            { site, source }
          )
        : translate(
            'browser.cookieImport.agentPrompt.refreshMany',
            "Refresh cookies for {{sites}} from {{source}} into this profile. Other sites aren't touched.",
            { sites: siteList, source }
          )
      : site
        ? translate(
            'browser.cookieImport.agentPrompt.importSingle',
            "Import {{site}} cookies from {{source}} into this profile. Other sites aren't touched.",
            { site, source }
          )
        : translate(
            'browser.cookieImport.agentPrompt.importMany',
            "Import cookies for {{sites}} from {{source}} into this profile. Other sites aren't touched.",
            { sites: siteList, source }
          )
    const allowed = await confirm({
      aboveMenus: true,
      signal,
      title,
      description,
      confirmLabel: refresh
        ? translate('browser.cookieRefresh.actionShort', 'Refresh')
        : translate('browser.import.actionShort', 'Import'),
      cancelLabel: translate('browser.cookieImport.agentPrompt.deny', "Don't allow"),
      // Why: an agent asks from the background, so the user may be typing when it opens.
      initialFocus: 'dialog',
      ignoresOpeningGesture: true
    })
    return allowed ? 'allow' : 'deny'
  }
}
