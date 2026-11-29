import { isPluginInstallLinkArgument } from '../../../shared/plugins/catalog/plugin-install-link'
import { URL_SCHEME } from '../../../shared/app-lifecycle/identity/product-identity'
import { parseSkillShareId } from '../../../shared/skills/sharing/skill-share-link'

/** macOS open-url: claim only links Kairo routes, so other schemes keep their default handling.
 *  `orca://` links still route when explicitly opened, so Orca imports keep working. */
export function isRoutedOrcaDeepLink(url: string): boolean {
  return (
    isKairoOrLegacyOrcaLink(url) &&
    (parseSkillShareId(url) !== null || isPluginInstallLinkArgument(url))
  )
}

function isKairoOrLegacyOrcaLink(url: string): boolean {
  const lower = url.trim().toLowerCase()
  return lower.startsWith(`${URL_SCHEME}://`) || lower.startsWith('orca://')
}
