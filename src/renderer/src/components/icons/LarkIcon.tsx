import type { SVGProps } from 'react'

export function LarkIcon(props: SVGProps<SVGSVGElement>): React.JSX.Element {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" {...props}>
      <path
        d="M4.2 5.2L12.8 11.1L9.2 14.3L3.5 9.1C3.1 8.7 3.1 7.9 3.4 7.3L4.2 5.2Z"
        fill="currentColor"
        opacity="0.55"
      />
      <path
        d="M12.8 11.1L20.6 7.4C20.2 10.7 18.6 13.7 16.0 15.8L9.2 14.3L12.8 11.1Z"
        fill="currentColor"
      />
      <path
        d="M4.2 5.2L12.8 11.1L15.4 8.8L7.6 3.7C6.4 2.9 4.8 3.6 4.2 5.2Z"
        fill="currentColor"
        opacity="0.8"
      />
      <path
        d="M9.2 14.3L16.0 15.8C13.3 18.0 9.8 19.3 6.2 19.5C7.0 17.5 8.0 15.7 9.2 14.3Z"
        fill="currentColor"
        opacity="0.65"
      />
    </svg>
  )
}
