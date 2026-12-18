import { useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'

type TriggerProps = React.ComponentPropsWithoutRef<'span'>
export type PreviewAnchor = { node: HTMLSpanElement | null; bind: (props: TriggerProps) => void }
type Target = React.RefObject<PreviewAnchor | null>

// Keep the same DOM node through first hover so focus and any selection survive.
export function PreviewLink({
  target,
  initial,
  children,
  ...props
}: TriggerProps & { target: Target; initial: TriggerProps }): React.JSX.Element {
  const node = useRef<HTMLSpanElement>(null)
  const [bound, bind] = useState<TriggerProps>()
  useImperativeHandle(target, () => ({ node: node.current, bind }), [])
  return (
    <span
      ref={node}
      data-slot="hover-card-trigger"
      data-state="closed"
      onTouchStart={(event) => event.preventDefault()}
      {...(bound ?? initial)}
      {...props}
    >
      {children}
    </span>
  )
}

// Let Radix attach its ref and event handlers to the already mounted link.
export function PreviewLinkBinding({
  target,
  ref,
  ...props
}: React.ComponentPropsWithRef<'span'> & { target: Target }): null {
  useImperativeHandle<HTMLSpanElement | null, HTMLSpanElement | null>(
    ref,
    () => target.current?.node ?? null,
    [target]
  )
  useLayoutEffect(() => target.current?.bind(props), [props, target])
  return null
}
