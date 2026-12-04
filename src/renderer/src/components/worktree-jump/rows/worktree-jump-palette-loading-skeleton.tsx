import type React from 'react'
import { useTranslate } from '@/i18n/use-translate'

type SkeletonRowSpec = {
  readonly titlePct: number
  readonly subPct: number
  readonly pillPx: number
  readonly sectionWidthPx?: number
}

// 8 rows (42px) + 2 section headers (22px + 30px) = 388px inner height (+ 18px list padding = 406px).
const SKELETON_ROWS: readonly SkeletonRowSpec[] = [
  { titlePct: 38, subPct: 18, pillPx: 86, sectionWidthPx: 132 },
  { titlePct: 48, subPct: 22, pillPx: 108 },
  { titlePct: 32, subPct: 16, pillPx: 78 },
  { titlePct: 52, subPct: 20, pillPx: 96 },
  { titlePct: 42, subPct: 17, pillPx: 88, sectionWidthPx: 84 },
  { titlePct: 46, subPct: 21, pillPx: 102 },
  { titlePct: 35, subPct: 15, pillPx: 82 },
  { titlePct: 50, subPct: 19, pillPx: 92 }
]

export function WorktreeJumpPaletteLoadingSkeleton(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div data-slot="palette-loading-skeleton" role="status" aria-live="polite">
      <span className="sr-only">
        {t('worktreeJumpPalette.loadingResults', 'Loading search results')}
      </span>
      <div aria-hidden="true">
        {SKELETON_ROWS.map((row, index) => (
          <div key={index}>
            {row.sectionWidthPx !== undefined ? (
              <div
                data-slot="palette-skeleton-section"
                className={
                  index === 0
                    ? 'mx-0.5 mt-0.5 mb-1 flex h-4 items-center px-3'
                    : 'mx-0.5 mt-2.5 mb-1 flex h-4 items-center px-3'
                }
              >
                <div
                  className="palette-skeleton-bar h-[9px] shrink-0 rounded-[3px]"
                  style={{ width: `${row.sectionWidthPx}px` }}
                />
              </div>
            ) : null}
            <div
              data-slot="palette-skeleton-row"
              className="mx-0.5 flex h-[42px] items-center gap-3 rounded-lg border border-transparent px-3"
            >
              <div className="palette-skeleton-bar size-4 shrink-0 rounded-full" />
              <div className="flex min-w-0 flex-1 items-center justify-between gap-3 overflow-hidden">
                <div className="flex min-w-0 flex-1 items-center gap-2.5 overflow-hidden">
                  <div
                    className="palette-skeleton-bar h-3 shrink-0 rounded-[4px]"
                    style={{ width: `${row.titlePct}%` }}
                  />
                  <div
                    className="palette-skeleton-bar hidden h-2.5 min-w-0 shrink rounded-[4px] opacity-65 @[441px]/palette:block"
                    style={{ width: `${row.subPct}%` }}
                  />
                </div>
                <div
                  className="palette-skeleton-bar hidden h-5 shrink-0 rounded-[6px] @[441px]/palette:block"
                  style={{ width: `${row.pillPx}px` }}
                />
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
