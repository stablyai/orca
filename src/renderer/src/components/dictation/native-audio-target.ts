export type NativeAudioTarget = {
  send: (dataUrl: string) => void | Promise<void>
  lifetime: AbortController
}

const targets = new WeakMap<HTMLElement, NativeAudioTarget>()

export function registerNativeAudioTarget(
  element: HTMLElement,
  send: NativeAudioTarget['send']
): () => void {
  const lifetime = new AbortController()
  targets.get(element)?.lifetime.abort()
  const target = { send, lifetime }
  targets.set(element, target)
  return () => {
    if (targets.get(element) === target) {
      targets.delete(element)
    }
    lifetime.abort()
  }
}

export function getNativeAudioTarget(element: Element | null): NativeAudioTarget | undefined {
  while (element?.shadowRoot?.activeElement) {
    element = element.shadowRoot.activeElement
  }
  while (element) {
    if (element instanceof HTMLElement) {
      const target = targets.get(element)
      if (target) {
        return target
      }
    }
    const parent = element.assignedSlot ?? element.parentElement
    if (parent) {
      element = parent
    } else {
      const root = element.getRootNode()
      element = root instanceof ShadowRoot ? root.host : null
    }
  }
  return undefined
}
