import type {
  BrowserExtensionLoadResult,
  BrowserExtensionSummaryListResult,
  BrowserExtensionReloadResult
} from '../../shared/browser/extensions/browser-extension-types'
import type { CommandHandler } from '../dispatch/dispatch'
import { getPresentStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { resolveRepoPathArgument } from '../projects/repo-path-arguments'
import { withClientHostedPagesNote } from './browser-format'

export const BROWSER_EXTENSION_HANDLERS: Record<string, CommandHandler> = {
  'extension list': async ({ flags, client, json }) => {
    const profileId = getPresentStringFlag(flags, 'profile')
    const result = await client.call<BrowserExtensionSummaryListResult>(
      'browser.extensionList',
      profileId !== undefined ? { profileId } : {}
    )
    printResult(result, json, (value) =>
      withClientHostedPagesNote(
        !value.active
          ? 'Browser extensions are turned off in Settings › Browser › Extensions.'
          : value.extensions.length === 0
            ? 'No browser extensions installed.'
            : value.extensions
                .map(
                  (extension) =>
                    `${extension.id}\t${extension.name}\t${extension.version}\t${extension.enabled ? 'enabled' : 'disabled'}\t${extension.source}\t${extension.path}`
                )
                .join('\n'),
        value
      )
    )
  },
  'extension load': async ({ flags, client, cwd, json }) => {
    const path = getRequiredStringFlag(flags, 'path')
    const profileId = getPresentStringFlag(flags, 'profile')
    const result = await client.call<BrowserExtensionLoadResult>('browser.extensionLoad', {
      path: resolveRepoPathArgument(path, cwd, client.isRemote, 'Remote extension source'),
      ...(profileId !== undefined ? { profileId } : {})
    })
    printResult(result, json, (value) =>
      withClientHostedPagesNote(
        `Loaded ${value.name} ${value.version} (${value.id}), enabled in: ${value.enabledProfileIds.join(', ')}`,
        value
      )
    )
  },
  'extension reload': async ({ flags, client, cwd, json }) => {
    const extensionId = getPresentStringFlag(flags, 'extension-id')
    const path = getPresentStringFlag(flags, 'path')
    const result = await client.call<BrowserExtensionReloadResult>('browser.extensionReload', {
      ...(extensionId !== undefined ? { extensionId } : {}),
      ...(path !== undefined
        ? {
            path: resolveRepoPathArgument(path, cwd, client.isRemote, 'Remote extension source')
          }
        : {})
    })
    printResult(result, json, (value) =>
      withClientHostedPagesNote(
        `Reloaded extension ${value.extensionId} across all profiles where it is enabled.`,
        value
      )
    )
  }
}
