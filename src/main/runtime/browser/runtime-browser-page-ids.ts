export function collectRuntimeBrowserPageIds(args: {
  worktreeId: string
  registryPages: readonly { browserPageId: string }[]
  backend: { ownsTab(pageId: string): boolean } | null | undefined
  bridge:
    | {
        getRegisteredTabs(worktreeId: string): ReadonlyMap<string, unknown>
        hasListedServerPopupPages?(worktreeId: string): boolean
        isListedServerPopupPage?(pageId: string): boolean
      }
    | null
    | undefined
  unstartedServeTabs: readonly { browserPageId: string }[]
  engineSessionTabs?: readonly { browserPageId?: string | null }[]
}): ReadonlySet<string> {
  const ids = new Set(args.registryPages.map((page) => page.browserPageId))
  if (args.backend || args.bridge?.hasListedServerPopupPages?.(args.worktreeId)) {
    for (const pageId of args.bridge?.getRegisteredTabs(args.worktreeId).keys() ?? []) {
      if (args.backend?.ownsTab(pageId) || args.bridge?.isListedServerPopupPage?.(pageId)) {
        ids.add(pageId)
      }
    }
    if (args.backend) {
      for (const tab of args.unstartedServeTabs) {
        ids.add(tab.browserPageId)
      }
    }
  }
  if (!args.backend) {
    for (const tab of args.engineSessionTabs ?? []) {
      if (tab.browserPageId) {
        ids.add(tab.browserPageId)
      }
    }
  }
  return ids
}
