import type { Translate } from '@/i18n/use-translate'
import {
  CATALOG_GIT_MISSING,
  CATALOG_WINDOWS_GIT_MISSING,
  readCatalogGitErrorCode
} from '../../../../../shared/plugins/catalog/plugin-catalog-git-error'

export function pluginCatalogGitCopy(cause: unknown, t: Translate): string | undefined {
  const code = readCatalogGitErrorCode(cause)
  if (code === CATALOG_WINDOWS_GIT_MISSING) {
    return t(
      'plugins.catalogWindowsGitMissing',
      'Quibo can’t find Git on Windows. Git in WSL alone won’t work. Install Git for Windows or add Git to the Windows PATH, then restart Quibo and refresh.'
    )
  }
  if (code === CATALOG_GIT_MISSING) {
    return t(
      'plugins.catalogGitMissing',
      'Quibo can’t find Git. Install Git on this computer or add it to PATH, then restart Quibo and refresh.'
    )
  }
  return undefined
}
