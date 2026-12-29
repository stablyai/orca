export function ItsaplanIcon({ className }: { className?: string }): React.JSX.Element {
  return (
    <svg viewBox="3.5 3 26 26" aria-hidden className={className} fill="currentColor">
      {/* Official mark, cropped to its width so it stays readable at 14px. */}
      <rect x="13" y="14.3" width="6" height="3.4" rx="1.7" opacity="0.4" />
      <circle cx="9.5" cy="16" r="6" />
      <rect
        x="17"
        y="10.5"
        width="11"
        height="11"
        rx="3.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
      />
    </svg>
  )
}
