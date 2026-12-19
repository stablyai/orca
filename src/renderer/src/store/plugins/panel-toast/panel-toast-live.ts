/** The loaded document currently able to show a toast for each tab. A replacement frame gets a
 *  new id; a session token renewal keeps it. */
const liveByTab = new Map<string, string>()

export function registerPanelToastInstance(tabKey: string, instanceId: string): () => void {
  liveByTab.set(tabKey, instanceId)
  return () => {
    if (liveByTab.get(tabKey) === instanceId) {
      liveByTab.delete(tabKey)
    }
  }
}

export function isPanelToastInstanceCurrent(tabKey: string, instanceId: string): boolean {
  return liveByTab.get(tabKey) === instanceId
}
