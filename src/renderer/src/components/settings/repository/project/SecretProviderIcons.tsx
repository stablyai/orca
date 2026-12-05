import { cn } from '@/lib/class-names'

type BrandIconProps = {
  className?: string
}

/** Crisp monochrome AWS mark for secret provider rows and dialogs. */
export function AwsBrandIcon({ className }: BrandIconProps): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={cn('size-4 shrink-0', className)}
    >
      <path
        d="M12 3.25 4.25 7.5v7.25L12 19l7.75-4.25V7.5L12 3.25Z"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinejoin="round"
      />
      <path
        d="M4.5 7.75 12 11.9l7.5-4.15M12 11.9V19"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinejoin="round"
      />
      <path
        d="M5.5 20.5c3.9 2 9.1 2 13 0"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
    </svg>
  )
}

/** Crisp monochrome 1Password keyhole mark for secret provider rows and dialogs. */
export function OnePasswordBrandIcon({ className }: BrandIconProps): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={cn('size-4 shrink-0', className)}
    >
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm-1.25 4.5a1.25 1.25 0 0 1 2.5 0v2.9l1 .85a.75.75 0 0 1 0 1.15l-1 .85v5.25a1.25 1.25 0 0 1-2.5 0v-2.9l-1-.85a.75.75 0 0 1 0-1.15l1-.85V6.5Z"
        fill="currentColor"
      />
    </svg>
  )
}
