import type { SVGProps } from 'react'

export function IMessageIcon(props: SVGProps<SVGSVGElement>): React.JSX.Element {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" {...props}>
      <path d="M12 2C6.1 2 1.3 6 1.3 11c0 2.8 1.55 5.3 4 6.95-.19 1.5-.84 2.82-1.84 3.71 1.84-.1 3.8-.7 5.22-1.78 1.06.26 2.17.39 3.32.39 5.91 0 10.7-4.03 10.7-9.02C22.7 6 17.91 2 12 2Z" />
    </svg>
  )
}
