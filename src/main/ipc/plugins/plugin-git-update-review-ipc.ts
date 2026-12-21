import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { pluginUpdateIdSchema } from '../../../shared/plugins/workers/plugin-host-api-self-update'
import type { Store } from '../../persistence/loading-store/store'
import type { IpcMainInvokeEvent } from 'electron'
import { isQualifiedPluginKey } from '../../../shared/plugins/frames/plugin-tab-key'
import { PLUGIN_GIT_UPDATE_REVIEW_CHANNEL } from '../../../shared/plugins/installation/plugin-git-update-review'
import { memoizeSuccessfulLoad } from '../../../shared/concurrency/memoize-successful-load'
import { setPluginDesktopSelfUpdater } from '../../plugins/panels/desktop-actions/plugin-frame-desktop-services'
import type { PluginService } from '../../plugins/plugin-service'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { fullAppWindows, isFullTrustWindowSender } from '../../window/app-window-registry'

const checkSchema = lazyZodSchema(() =>
  z.strictObject({ pluginKey: z.string().refine(isQualifiedPluginKey) })
)
const requestSchema = lazyZodSchema(() => checkSchema.extend({ candidateId: pluginUpdateIdSchema }))

function requireDesktop(event: IpcMainInvokeEvent): void {
  if (!isFullTrustWindowSender(event.sender) || event.senderFrame !== event.sender.mainFrame) {
    throw new Error('plugin updates require the desktop window')
  }
}

const decisionSchema = lazyZodSchema(() =>
  z.strictObject({ reviewId: pluginUpdateIdSchema, approve: z.boolean() })
)

export function registerPluginGitUpdateReview(
  store: Store,
  pluginService: PluginService,
  ipc: IpcHandleRegistrar
): void {
  const loadUpdater = memoizeSuccessfulLoad(() =>
    import('../../plugins/installation/plugin-git-self-update').then(
      ({ PluginGitSelfUpdater: SelfUpdater }) =>
        new SelfUpdater({
          service: pluginService,
          isCurrentWindow: (id) => fullAppWindows().some((entry) => entry.webContentsId === id),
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
    )
  )
  setPluginDesktopSelfUpdater(loadUpdater)
  ipc.handle('plugins:checkGitUpdate', async (event, args: unknown) => {
    requireDesktop(event)
    const { pluginKey } = checkSchema.parse(args)
    await pluginService.whenReady()
    return (await loadUpdater()).check(pluginKey, event.sender.id)
  })
  ipc.handle('plugins:requestGitUpdate', async (event, args: unknown) => {
    requireDesktop(event)
    const { pluginKey, candidateId } = requestSchema.parse(args)
    const { sender } = event
    return (await loadUpdater()).request(pluginKey, sender.id, candidateId, (review) =>
      sender.send(PLUGIN_GIT_UPDATE_REVIEW_CHANNEL, review)
    )
  })
  ipc.handle('plugins:decideGitUpdateReview', async (event, args: unknown) => {
    requireDesktop(event)
    const { reviewId, approve } = decisionSchema.parse(args)
    return (await loadUpdater()).decide(event.sender.id, reviewId, approve)
  })
}
