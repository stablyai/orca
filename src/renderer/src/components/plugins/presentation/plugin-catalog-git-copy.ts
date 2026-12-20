import type { Translate } from '@/i18n/use-translate'
import {
  CATALOG_GIT_MISSING,
  isCatalogWslUnavailable,
  CATALOG_WINDOWS_GIT_MISSING,
  readCatalogGitErrorCode
} from '../../../../../shared/plugins/catalog/plugin-catalog-git-error'

export function pluginCatalogGitCopy(cause: unknown, t: Translate): string | undefined {
  if (isCatalogWslUnavailable(cause)) {
    return t(
      'plugins.catalogWslUnavailable',
      'Start your WSL distribution and refresh, or install Git for Windows.'
    )
  }
  const code = readCatalogGitErrorCode(cause)
  if (code === CATALOG_WINDOWS_GIT_MISSING) {
    return t(
      'plugins.catalogWindowsGitMissing',
      'Install Git for Windows or install Git in your WSL distribution, then refresh.'
    )
  }
  if (code === CATALOG_GIT_MISSING) {
    return t(
      'plugins.catalogGitMissing',
      'Orca can’t find Git. Install Git on this computer or add it to PATH, then restart Orca and refresh.'
    )
  }
  return undefined
}
