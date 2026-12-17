import type React from 'react'
import type { ThemeLookPalette } from './onboarding-theme-looks'

// Why inline colors throughout: each preview paints another theme's palette, not the live tokens.

/** A tiny Topo window in one look: sidebar, tab strip, and an agent transcript as color bars. */
export function ThemeLookCardPreview({
  palette
}: {
  palette: ThemeLookPalette
}): React.JSX.Element {
  const { terminal: t } = palette
  const line = (parts: [string, string, number?][]): React.JSX.Element => (
    <div className="flex h-[3px] gap-[4px]">
      {parts.map(([color, width, opacity], index) => (
        <span
          key={index}
          className="rounded-full"
          style={{ background: color, width, opacity: opacity ?? 0.85 }}
        />
      ))}
    </div>
  )
  return (
    <div aria-hidden="true" className="flex size-full" style={{ background: palette.background }}>
      <div
        className="flex w-[26%] shrink-0 flex-col gap-[6px] px-2 py-2.5"
        style={{ background: palette.sidebar, borderRight: `1px solid ${palette.border}` }}
      >
        {[75, 58, 45].map((width, index) => (
          <span
            key={index}
            className="h-[3px] rounded-full"
            style={{
              background: index === 0 ? palette.foreground : palette.mutedForeground,
              width: `${width}%`,
              opacity: index === 0 ? 0.55 : 0.28
            }}
          />
        ))}
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div
          className="flex h-3 shrink-0 items-center gap-1.5 px-2"
          style={{ borderBottom: `1px solid ${palette.border}` }}
        >
          <span
            className="h-[2.5px] w-6 rounded-full"
            style={{ background: palette.primary, opacity: 0.7 }}
          />
          <span
            className="h-[2.5px] w-4 rounded-full"
            style={{ background: palette.mutedForeground, opacity: 0.25 }}
          />
        </div>
        <div
          className="flex flex-1 flex-col justify-center gap-[6px] px-2.5 py-2"
          style={{ background: t.background }}
        >
          {line([
            [t.magenta, '12%'],
            [t.foreground, '48%', 0.75]
          ])}
          {line([
            [t.blue, '16%'],
            [t.muted, '38%', 0.65]
          ])}
          {line([
            [t.green, '34%'],
            [t.cyan, '22%', 0.75]
          ])}
          {line([
            [t.yellow, '12%'],
            [t.foreground, '30%', 0.55]
          ])}
        </div>
      </div>
    </div>
  )
}
