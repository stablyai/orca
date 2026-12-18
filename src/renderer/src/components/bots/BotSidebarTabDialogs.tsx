import React from 'react'
import { LazyBotSidebarManageTabsDialog, LazyBotSidebarTabDialog } from './lazy-bot-dialogs'
import type { useBotSidebarTabsController } from './use-bot-sidebar-tabs-controller'

/** Renders the Bots sidebar's active tab create/edit or manage dialog. */
export function BotSidebarTabDialogs({
  controller
}: {
  controller: ReturnType<typeof useBotSidebarTabsController>
}): React.JSX.Element {
  return (
    <>
      {controller.tabDialog ? (
        <LazyBotSidebarTabDialog
          target={controller.tabDialog}
          onDeleteTab={controller.deleteTab}
          onClose={() => controller.setTabDialog(null)}
        />
      ) : null}
      {controller.manageTabsOpen ? (
        <LazyBotSidebarManageTabsDialog
          tabs={controller.tabs}
          metaByTabId={controller.metaByTabId}
          canCreateTab={controller.canCreateTab}
          onReorderTab={controller.reorderTab}
          onEditTab={(tab) => {
            controller.setManageTabsOpen(false)
            controller.setTabDialog({ mode: 'edit', tab })
          }}
          onDeleteTab={controller.deleteTab}
          onCreateTab={() => {
            controller.setManageTabsOpen(false)
            controller.setTabDialog({ mode: 'create' })
          }}
          onClose={() => controller.setManageTabsOpen(false)}
        />
      ) : null}
    </>
  )
}
