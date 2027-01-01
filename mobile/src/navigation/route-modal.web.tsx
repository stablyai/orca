import { useContext, useLayoutEffect, useRef } from 'react'
import { Modal, type HostInstance } from 'react-native'
import type { RouteModalProps } from './route-modal'
import { RouteBackActiveContext } from './route-shown'

/** A Modal the page shows only while its own screen is in front; covered, it is hidden and keeps its state. */
export function RouteModal({ onRequestClose, ...props }: RouteModalProps) {
  const front = useContext(RouteBackActiveContext)
  const contentRef = useRef<HostInstance>(null)
  useLayoutEffect(() => {
    // React Native Web gives no handle on its layer: the child of body it portals into, which also catches taps.
    const content: unknown = contentRef.current
    let layer = content instanceof HTMLElement ? content : null
    while (layer && layer.parentElement !== document.body) {
      layer = layer.parentElement
    }
    if (!layer) {
      return
    }
    if (
      !front &&
      document.activeElement instanceof HTMLElement &&
      layer.contains(document.activeElement)
    ) {
      document.activeElement.blur()
    }
    layer.style.visibility = front ? '' : 'hidden'
  }, [front, props.visible])
  return <Modal {...props} ref={contentRef} onRequestClose={front ? onRequestClose : undefined} />
}
