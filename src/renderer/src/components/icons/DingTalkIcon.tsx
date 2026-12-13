import type { SVGProps } from 'react'

/** A simplified DingTalk wing mark in currentColor. */
export function DingTalkIcon(props: SVGProps<SVGSVGElement>): React.JSX.Element {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" {...props}>
      <path
        d="M19.6 7.2C17.4 8.6 12.7 9.6 7.6 8.9C6.6 8.8 6.3 9.4 6.9 10.1C8 11.4 9.7 12.4 11.6 12.9L9.5 13.6C8.9 13.8 8.9 14.3 9.4 14.5L11.4 15.3L10.6 19.4C10.5 19.9 11 20.1 11.3 19.7L17.4 12.2C17.8 11.7 17.5 11.2 16.9 11.3L14.6 11.6C16.6 10.6 18.5 9.4 19.9 8C20.3 7.6 20.1 7 19.6 7.2Z"
        fill="currentColor"
      />
      <path
        d="M4.8 5.6C4.4 5.4 4 5.8 4.2 6.2C5.1 7.8 6.4 9.3 8 10.4C8.5 10.7 9 10.3 8.7 9.8C8.2 9.1 7.9 8.5 7.8 7.9C6.8 7.4 5.8 6.6 4.8 5.6Z"
        fill="currentColor"
        opacity="0.6"
      />
    </svg>
  )
}
