/** The chat context menu offers "Annotate" for elements carrying this attribute. */
const ANNOTATE_IMAGE_SELECTOR = '[data-native-chat-annotate-image]'

// Why: each image's handler closes over its own state, which a DOM attribute cannot carry.
const annotateByElement = new WeakMap<Element, () => boolean>()

/** Offers Annotate for an image control while it is on screen; undefined takes it away. */
export function registerNativeChatImageAnnotate(
  element: Element | null,
  annotate: (() => boolean) | undefined
): void {
  if (!element) {
    return
  }
  if (!annotate) {
    annotateByElement.delete(element)
    element.removeAttribute('data-native-chat-annotate-image')
    return
  }
  annotateByElement.set(element, annotate)
  element.setAttribute('data-native-chat-annotate-image', '')
}

/** Opens the annotator for the image under target; undefined when it has none. */
export function readNativeChatImageAnnotate(
  target: EventTarget | null
): (() => boolean) | undefined {
  const element = target instanceof Element ? target.closest(ANNOTATE_IMAGE_SELECTOR) : null
  return element ? annotateByElement.get(element) : undefined
}
