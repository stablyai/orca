export function NotionIcon({ className }: { className?: string }): React.JSX.Element {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={className} fill="currentColor">
      {/* Simplified monochrome provider glyph: a page with an N. */}
      <path
        fillRule="evenodd"
        d="M4 2h16a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm0 2v16h16V4H4zm3 3h2.6l4.9 7V7H17v10h-2.6l-4.9-7v7H7V7z"
      />
    </svg>
  )
}
