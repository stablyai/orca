import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { pluginUpdateIdSchema } from '../../../shared/plugins/workers/plugin-host-api-self-update'
import type { Store } from '../../persistence/loading-store/store'
import type { PluginGitSelfUpdater } from '../../plugins/installation/plugin-git-self-update'
import { setPluginDesktopSelfUpdater } from '../../plugins/panels/desktop-actions/plugin-frame-desktop-services'
import type { PluginService } from '../../plugins/plugin-service'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { getTrustedUIRendererWebContents, isTrustedUIRenderer } from '../ui'

const decisionSchema = lazyZodSchema(() =>
  z.strictObject({ reviewId: pluginUpdateIdSchema, approve: z.boolean() })
)

export function registerPluginGitUpdateReview(
  store: Store,
  pluginService: PluginService,
  ipc: IpcHandleRegistrar
): void {
  let updater: Promise<PluginGitSelfUpdater> | undefined
  const loadUpdater = (): Promise<PluginGitSelfUpdater> =>
    (updater ??= import('../../plugins/installation/plugin-git-self-update').then(
      ({ PluginGitSelfUpdater: SelfUpdater }) =>
        new SelfUpdater({
          service: pluginService,
          isCurrentWindow: (id) => getTrustedUIRendererWebContents()?.id === id,
          approve: async (pluginKey, reviewedFingerprint, approvalStillApplies) => {
            const { applyPluginConsent } =
              await import('../../plugins/activation/plugin-enablement')
            await applyPluginConsent({
              store,
              pluginService,
              pluginKey,
              reviewedFingerprint,
              decision: 'approve',
              approvalStillApplies
            })
          }
        })
    ))
  setPluginDesktopSelfUpdater(loadUpdater)
  ipc.handle('plugins:decideGitUpdateReview', async (event, args: unknown) => {
    if (!isTrustedUIRenderer(event.sender) || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('plugin update review requires the desktop window')
    }
    const { reviewId, approve } = decisionSchema.parse(args)
    return (await loadUpdater()).decide(event.sender.id, reviewId, approve)
  })
}
