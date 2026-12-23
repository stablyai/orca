import type React from 'react'
import { useMemo, useRef } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useActivityInboxKeyboard } from '../activity/inbox/use-activity-inbox-keyboard'
import type { QuiboPipelineListKind } from './QuiboPipelineNotices'
import type { QuiboPipelineRow } from './quibo-pipeline-rows'
import { QuiboPipelineRowView, type QuiboPipelineRowActions } from './QuiboPipelineRow'

// These rows only open, so the inbox's other row keys do nothing.
const INERT_KEYS = {
  onToggleRead: () => false,
  onClear: () => false,
  onPick: () => {},
  onDropPicks: () => false,
  onMarkAllRead: () => {}
}

export function QuiboPipelineTable({
  kind,
  rows,
  showComputer,
  selectedKey,
  fallbackFocusRef,
  ...actions
}: QuiboPipelineRowActions & {
  kind: QuiboPipelineListKind
  rows: readonly QuiboPipelineRow[]
  selectedKey: string | null
  showComputer: boolean
  fallbackFocusRef: React.RefObject<HTMLElement | null>
  onOpenTicket: (row: QuiboPipelineRow) => void
}): React.JSX.Element {
  const t = useTranslate()
  const listRef = useRef<HTMLTableSectionElement>(null)
  const orderedKeys = useMemo(() => rows.map(({ key }) => key), [rows])
  const { onKeyDown, onFocus } = useActivityInboxKeyboard({
    listRef,
    fallbackFocusRef,
    orderedKeys,
    ...INERT_KEYS
  })
  const head = 'px-2 py-2 text-left font-medium first:pl-3'
  return (
    <div className="shrink-0 overflow-x-auto rounded-md border border-border bg-card scrollbar-sleek">
      <table className="w-full min-w-[980px] table-fixed text-xs">
        <thead>
          <tr className="border-b border-border text-2xs text-muted-foreground">
            <th className={head}>{t('quibo.shell.factory.columnTicket', 'Ticket')}</th>
            <th className={`w-[72px] ${head}`}>{t('quibo.shell.factory.columnType', 'Type')}</th>
            <th className={`w-[132px] ${head}`}>{t('quibo.shell.factory.columnPhase', 'Phase')}</th>
            <th className={`w-[80px] ${head}`}>{t('quibo.shell.factory.columnAgent', 'Agent')}</th>
            <th className={`w-[96px] ${head}`}>{t('quibo.shell.factory.columnPr', 'PR')}</th>
            <th className={`w-[80px] ${head}`}>{t('quibo.shell.factory.columnCi', 'CI')}</th>
            <th className={`w-[92px] ${head}`}>
              {t('quibo.shell.factory.columnReview', 'Review')}
            </th>
            <th className={`w-[92px] ${head}`}>
              {kind === 'runs'
                ? t('quibo.shell.factory.columnRunAge', 'Run age')
                : t('quibo.shell.factory.columnAge', 'Age')}
            </th>
            <th className="w-[112px]">
              <span className="sr-only">{t('quibo.shell.factory.columnLinks', 'Links')}</span>
            </th>
          </tr>
        </thead>
        <tbody ref={listRef} onKeyDown={onKeyDown} onFocus={onFocus}>
          {rows.map((row) => (
            <QuiboPipelineRowView
              key={row.key}
              kind={kind}
              row={row}
              showComputer={showComputer}
              selected={row.key === selectedKey}
              {...actions}
            />
          ))}
        </tbody>
      </table>
    </div>
  )
}
