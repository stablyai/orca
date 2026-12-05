import { cn } from '@/lib/class-names'

type BrandIconProps = {
  className?: string
}

// Why: the AWS wordmark's letters are ~5px tall at row size and rasterize as mush, so the AWS mark
// is a solid rounded tile with the smile arrow cut out via evenodd on a 16px grid so it stays sharp
// at 14px and 16px. The 1Password path is the official mark from Simple Icons (CC0). Both fill with
// currentColor so they follow the surrounding text color in light and dark themes.

/** AWS smile-arrow tile, for secret provider rows and dialogs. */
export function AwsBrandIcon({ className }: BrandIconProps): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="currentColor"
      shapeRendering="geometricPrecision"
      aria-hidden="true"
      className={cn('size-4 shrink-0', className)}
    >
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M3.5 0H12.5A3.5 3.5 0 0 1 16 3.5V12.5A3.5 3.5 0 0 1 12.5 16H3.5A3.5 3.5 0 0 1 0 12.5V3.5A3.5 3.5 0 0 1 3.5 0ZM2.35 6.45a.85.85 0 0 1 1.2-.05C5.1 7.85 6.5 8.65 8 8.65c1.3 0 2.55-.55 3.85-1.65H10.5a.8.8 0 0 1 0-1.6h2.85a.8.8 0 0 1 .8.8v2.85a.8.8 0 0 1-1.6 0V7.95C11.15 9.35 9.65 10.25 8 10.25c-1.95 0-3.75-.95-5.6-2.6a.85.85 0 0 1-.05-1.2Z"
      />
    </svg>
  )
}

/** 1Password circle with the notched keyhole, for secret provider rows and dialogs. */
export function OnePasswordBrandIcon({ className }: BrandIconProps): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      shapeRendering="geometricPrecision"
      aria-hidden="true"
      className={cn('size-4 shrink-0', className)}
    >
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M12 0c6.627 0 12 5.373 12 12 0 6.628-5.373 12-12 12S0 18.628 0 12C0 5.373 5.373 0 12 0m-.893 4.86c-.485 0-.727.001-.913.095a.87.87 0 0 0-.378.379c-.094.185-.095.428-.095.912v2.747c0 .12 0 .182.016.238q.02.075.065.138a1 1 0 0 0 .175.162l.695.564c.113.092.17.139.19.194a.22.22 0 0 1 0 .15c-.02.056-.077.102-.19.194l-.695.564a1 1 0 0 0-.175.162.4.4 0 0 0-.065.138 1 1 0 0 0-.016.238v6.019c0 .485 0 .728.095.913a.87.87 0 0 0 .378.378c.186.094.428.094.913.094h1.786c.485 0 .727 0 .913-.094a.87.87 0 0 0 .378-.378c.095-.185.095-.428.095-.913v-2.747c0-.12 0-.182-.016-.238a.4.4 0 0 0-.065-.138 1 1 0 0 0-.175-.162l-.695-.564c-.113-.092-.17-.138-.191-.193a.22.22 0 0 1 0-.152c.02-.055.078-.1.19-.193l.696-.564a1 1 0 0 0 .175-.162.4.4 0 0 0 .065-.138 1 1 0 0 0 .016-.238V6.246c0-.484 0-.727-.095-.912a.87.87 0 0 0-.378-.379c-.186-.094-.428-.094-.913-.094Z"
      />
    </svg>
  )
}
