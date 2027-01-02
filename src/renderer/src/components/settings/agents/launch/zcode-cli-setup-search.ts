import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { resolveAccountOwner } from '@/runtime/provider-accounts/ownership/wsl-host-account-owner'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { SettingsSearchEntry } from '../../search/settings-search'
import { searchKeywords } from '../../search/settings-search-keywords'

export function isZcodeCliSetupVisible(args: {
  isWebClient: boolean
  pickedHost?: RuntimeClientTarget
  defaultHost: RuntimeClientTarget
  runtimeEnvironments: Parameters<typeof resolveAccountOwner>[1]
}): boolean {
  if (args.isWebClient) {
    return false
  }
  const effectiveTarget = args.pickedHost ?? args.defaultHost
  return resolveAccountOwner(effectiveTarget, args.runtimeEnvironments).target.kind === 'local'
}

export const getZcodeCliSetupSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate('auto.components.settings.ZcodeCliSetupSection.title', 'Use GLM with ZCode'),
  description: translate(
    'auto.components.settings.ZcodeCliSetupSection.description',
    'Sign in to the standalone ZCode CLI to use your own GLM accounts, including Start Plan. Turn on usage-only mode above if you also save a Coding Plan API key.'
  ),
  keywords: searchKeywords([
    ['auto.components.settings.appearance.search.zcode', 'zcode'],
    ['auto.components.settings.accounts.search.zcodePlan.kw.glm', 'glm'],
    ['auto.components.settings.accounts.search.b0a4e8c6d9', 'oauth'],
    ['auto.components.settings.accounts.search.a9f3d7b5c8', 'login'],
    ['auto.components.settings.repository.search.fa3131f223', 'model'],
    ['auto.components.settings.accounts.search.3a9b6d2c4e', 'api key']
  ])
}))
