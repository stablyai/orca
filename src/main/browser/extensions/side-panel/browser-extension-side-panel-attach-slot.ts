export const BROWSER_EXTENSION_SIDE_PANEL_ATTACH_MARKER = 'data:text/html,orca-side-panel-attach-'

type SidePanelAttachHooks = {
  admit: (src: string, rendererId: number, partition: string) => boolean
  startGuest: (guest: Electron.WebContents) => boolean
}

let hooks: SidePanelAttachHooks | null = null

export function registerBrowserExtensionSidePanelAttachHooks(next: SidePanelAttachHooks): void {
  hooks = next
}

export function isBrowserExtensionSidePanelAttachMarker(src: string): boolean {
  return src.startsWith(BROWSER_EXTENSION_SIDE_PANEL_ATTACH_MARKER)
}

export function admitBrowserExtensionSidePanelAttach(
  src: string,
  rendererId: number,
  partition: string
): boolean {
  return hooks?.admit(src, rendererId, partition) ?? false
}

export function startBrowserExtensionSidePanelGuest(guest: Electron.WebContents): boolean {
  return hooks?.startGuest(guest) ?? false
}
