import type { CommandHandler } from '../dispatch/dispatch'
import { getPresentStringFlag } from '../arguments/flags'
import { printBrowserResult } from './browser-result-output'
import { resolveRepoPathArgument } from '../projects/repo-path-arguments'
import { withClientHostedPagesNote } from './browser-format'

export const BROWSER_EXTENSION_HANDLERS: Record<string, CommandHandler> = {
  'extension list': async ({ flags, client, json }) => {
    const profileId = getPresentStringFlag(flags, 'profile')
    const result = await client.call(
      'browser.extensionList',
      profileId !== undefined ? { profileId } : {}
    )
    printBrowserResult(result, json, (value) =>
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
  'extension reload': async ({ flags, client, cwd, json }) => {
    const extensionId = getPresentStringFlag(flags, 'extension-id')
    const path = getPresentStringFlag(flags, 'path')
    const result = await client.call('browser.extensionReload', {
      ...(extensionId !== undefined ? { extensionId } : {}),
      ...(path !== undefined
        ? {
            path: resolveRepoPathArgument(path, cwd, client.isRemote, 'Remote extension source')
          }
        : {})
    })
    printBrowserResult(result, json, (value) =>
      withClientHostedPagesNote(
        `Reloaded extension ${value.extensionId} across all profiles where it is enabled.`,
        value
      )
    )
  }
}
