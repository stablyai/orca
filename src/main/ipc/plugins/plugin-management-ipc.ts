import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { Store } from '../../persistence/loading-store/store'
import { getUserPluginsDir } from '../../plugins/discovery/plugin-discovery'
import {
  installPluginFromGit,
  installPluginFromLocalPath,
  readPluginLockfile,
  type PluginInstallResult
} from '../../plugins/installation/plugin-install'
import { revokePluginConsent } from '../../plugins/activation/plugin-enablement'
import { pluginInstallMove } from '../../plugins/cli/plugin-cli-install'
import { serializePluginMutation } from '../../plugins/installation/plugin-mutation-queue'
import { uninstallInstalledPlugin } from '../../plugins/installation/plugin-uninstall'
import { assertTeamAllowsUncatalogedPlugin } from '../../plugins/installation/plugin-team-install-policy'
import { readApprovedPluginNewFileTemplate } from '../../plugins/contributions/plugin-new-file-template'
import { readPluginPanelImage } from '../../plugins/panels/panel-lifetime/plugin-panel-image'
import type { clearPluginFrameStorage } from '../../plugins/panels/guest-isolation/plugin-frame-guest-sessions'
import { isQualifiedPluginKey } from '../../../shared/plugins/frames/plugin-tab-key'
import {
  PLUGIN_COMMIT_PATTERN,
  type PluginLockEntry
} from '../../../shared/plugins/installation/plugin-install-lockfile'
import { normalizePluginConsents } from '#shared/plugins/approval/plugin-consent-state'
import { isSafePluginGitUrl } from '../../../shared/plugins/installation/plugin-git-url'
import { resolvePluginGitSource } from '../../plugins/installation/plugin-git-ref-resolution'
import { listPluginsForClients } from '../../plugins/discovery/plugin-client-list'
import type { PluginService } from '../../plugins/plugin-service'
import { rendererPanelOwner } from './plugin-panel-owner-key'
import type { IpcHandleRegistrar } from '../lazy-ipc-group'

const readNewFileTemplateArgsSchema = lazyZodSchema(() =>
  z.object({
    pluginKey: z.string().min(1),
    newFileId: z.string().min(1)
  })
)

const installArgsSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('local-path'), path: z.string().min(1) }),
    z.object({
      kind: z.literal('git'),
      url: z.string().trim().min(1).refine(isSafePluginGitUrl, 'git URL must use HTTPS or SSH'),
      // Why: installs must stay reproducible even when callers bypass renderer validation.
      ref: z.string().trim().min(1),
      /** The commit the dialog showed; install fails if the ref moved since. */
      expectedCommit: z.string().regex(PLUGIN_COMMIT_PATTERN).optional()
    })
  ])
)

const resolveGitSourceArgsSchema = lazyZodSchema(() =>
  z.object({
    url: z.string().trim().min(1).refine(isSafePluginGitUrl, 'git URL must use HTTPS or SSH'),
    ref: z.string().trim().max(4096)
  })
)

const removeArgsSchema = lazyZodSchema(() =>
  z.object({
    pluginKey: z.string().refine(isQualifiedPluginKey, 'invalid qualified plugin key')
  })
)

export function parsePluginInstallArgs(args: unknown): z.infer<typeof installArgsSchema> {
  return installArgsSchema.parse(args)
}

export function registerPluginManagementHandlers(
  store: Store,
  pluginService: PluginService,
  ipc: IpcHandleRegistrar,
  clearFrameStorage: typeof clearPluginFrameStorage
): void {
  ipc.handle('plugins:readNewFileTemplate', async (_event, args: unknown) => {
    const parsed = readNewFileTemplateArgsSchema.parse(args)
    await pluginService.whenReady()
    return readApprovedPluginNewFileTemplate(pluginService, parsed.pluginKey, parsed.newFileId)
  })

  // Components panels' Image files: bytes from inside the plugin, never a URL the renderer loads.
  ipc.handle('plugins:panelImage', async (event, args: unknown) => {
    await pluginService.whenReady()
    const owner = rendererPanelOwner(event.sender.id)
    return readPluginPanelImage(
      {
        resolveComponentsPanelRoot: (token) =>
          pluginService.panels.componentsPanelRoot(owner, token)
      },
      args
    )
  })

  ipc.handle('plugins:resolveGitSource', async (_event, args: unknown) =>
    resolvePluginGitSource(resolveGitSourceArgsSchema.parse(args))
  )

  ipc.handle('plugins:install', async (_event, args: unknown) => {
    assertTeamAllowsUncatalogedPlugin()
    await pluginService.whenReady()
    const parsed = parsePluginInstallArgs(args)
    const pluginsDir = getUserPluginsDir(pluginService.options.userDataPath)
    const hostVersion = pluginService.options.hostVersion
    const blockedPluginReason = (pluginKey: string): string | null => {
      const block = pluginService.options.getPluginKillListEntry?.(pluginKey)
      return block?.team ? null : (block?.reason ?? null)
    }
    const location =
      parsed.kind === 'local-path'
        ? { kind: 'folder' as const, path: parsed.path }
        : { kind: 'repository' as const, url: parsed.url }
    const revoked: { from?: PluginLockEntry; approval?: string; apply?: () => Promise<void> } = {}
    const beforePublish = async (installed: PluginLockEntry | null): Promise<void> => {
      // An approval names the files, not their source, so a move must not carry it over.
      if (installed && pluginInstallMove(installed.source, location)) {
        const { pluginKey } = installed
        revoked.from = installed
        revoked.approval = normalizePluginConsents(store.getSettings().pluginConsents)[pluginKey]
        revoked.apply = revokePluginConsent({ store, pluginService, pluginKey })
      }
    }
    let result: PluginInstallResult
    try {
      result =
        parsed.kind === 'local-path'
          ? await installPluginFromLocalPath({
              pluginsDir,
              sourcePath: parsed.path,
              hostVersion,
              blockedPluginReason,
              beforePublish
            })
          : await installPluginFromGit({
              pluginsDir,
              url: parsed.url,
              ref: parsed.ref,
              ...(parsed.expectedCommit ? { expectedCommit: parsed.expectedCommit } : {}),
              hostVersion,
              blockedPluginReason,
              beforePublish
            })
      const { from, approval } = revoked
      if (!result.ok && from && approval) {
        // In the install queue, so a later uninstall or move cannot interleave with the put-back.
        await serializePluginMutation(pluginsDir, async () => {
          const { plugins } = await readPluginLockfile(pluginsDir)
          // A failed move keeps the approval only while the old source is still the recorded one.
          if (isDeepStrictEqual(plugins[from.pluginKey], from)) {
            const pluginConsents = normalizePluginConsents(store.getSettings().pluginConsents)
            store.updateSettings(
              { pluginConsents: { ...pluginConsents, [from.pluginKey]: approval } },
              { notifyListeners: true }
            )
          }
        })
      }
    } finally {
      // Outside the install queue, as applying waits on the plugin service queue.
      await revoked.apply?.()
    }
    if (result.ok) {
      await pluginService.replaceVersion(result.pluginKey, () => pluginService.refresh())
    }
    return result
  })

  ipc.handle('plugins:remove', async (_event, args: unknown) => {
    await pluginService.whenReady()
    const parsed = removeArgsSchema.parse(args)
    const removed = await uninstallInstalledPlugin({
      pluginService,
      store,
      pluginKey: parsed.pluginKey,
      afterRemove: clearFrameStorage
    })
    if (!removed) {
      throw new Error(`cannot remove protected or non-installed plugin ${parsed.pluginKey}`)
    }
    return listPluginsForClients(pluginService)
  })
}
