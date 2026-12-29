import type { SVGProps } from 'react'

/** A rounded speech bubble with two tails: WeCom chats, in the style of the other connector marks. */
export function WeComIcon(props: SVGProps<SVGSVGElement>): React.JSX.Element {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" {...props}>
      <path
        d="M12 3.5C6.8 3.5 2.6 7 2.6 11.3C2.6 13.7 3.9 15.8 5.9 17.3L5.2 20.5L8.7 18.6C9.7 18.9 10.8 19.1 12 19.1C17.2 19.1 21.4 15.6 21.4 11.3C21.4 7 17.2 3.5 12 3.5Z"
        fill="currentColor"
        opacity="0.55"
      />
      <path
        d="M12 6.2C15.7 6.2 18.6 8.5 18.6 11.3C18.6 14.1 15.7 16.4 12 16.4C11.1 16.4 10.2 16.3 9.4 16L7.3 17.1L7.7 15.2C6.2 14.3 5.4 12.9 5.4 11.3C5.4 8.5 8.3 6.2 12 6.2Z"
        fill="currentColor"
        opacity="0.8"
      />
    </svg>
  )
}
