// Commands that act on the page: they focus, edit, navigate or activate something, so a link or
// handler they reach may ask for an external app. Reads and probes are not here.
const PAGE_ACTING_CDP_METHODS: ReadonlySet<string> = new Set([
  'DOM.focus',
  'DOM.setFileInputFiles',
  'DOM.setNodeValue',
  'DOM.setNodeName',
  'DOM.setAttributeValue',
  'DOM.setAttributesAsText',
  'DOM.removeAttribute',
  'DOM.removeNode',
  'DOM.setOuterHTML',
  'DOM.moveTo',
  'DOM.copyTo',
  // A viewport change fires the page's resize handlers.
  'Emulation.setDeviceMetricsOverride',
  'Emulation.setVisibleSize',
  'Emulation.clearDeviceMetricsOverride',
  'Page.navigate',
  'Page.navigateToHistoryEntry',
  'Page.reload'
])

/**
 * Whether a CDP command acts on the page rather than reading it. Script runs only when it carries a
 * user gesture or its caller says it changes the page: most of them read it.
 */
export function cdpCommandActsOnPage(
  method: string,
  params: Record<string, unknown> | undefined,
  mutates: boolean
): boolean {
  if (method.startsWith('Input.')) {
    return true
  }
  if (method === 'Runtime.evaluate' || method === 'Runtime.callFunctionOn') {
    return mutates || params?.userGesture === true
  }
  return PAGE_ACTING_CDP_METHODS.has(method)
}
