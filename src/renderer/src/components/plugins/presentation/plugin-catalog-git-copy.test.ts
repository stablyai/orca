import { expect, it } from 'vitest'
import { pluginCatalogGitCopy } from './plugin-catalog-git-copy'
it('distinguishes an unavailable distro from missing Git after IPC flattening', () => {
  const copy = (code: string) => pluginCatalogGitCopy(new Error(`IPC: ${code}`), (key) => key)
  expect(copy('plugin_catalog_windows_git_missing')).toBe('plugins.catalogWindowsGitMissing')
  expect(copy('plugin_catalog_wsl_unavailable')).toBe('plugins.catalogWslUnavailable')
})
