import { Laptop, Loader2, X } from 'lucide-react'
import { TabHoverCard } from '../strip/TabHoverCard'
import { useTranslate } from '@/i18n/use-translate'
import type { ClientHostedBrowserRow } from '../../../../../shared/browser/client-hosting/client-hosted-browser-rows'
import { getTabRootStateClasses, INACTIVE_TAB_CLOSE_BUTTON_CLASSES } from '../strip/drop-indicator'
import {
  describeClientHostedBrowserRowHost,
  getClientHostedBrowserRowLabel
} from './client-hosted-browser-row-label'
import { isTabCloseClick } from '@/lib/overlay-interaction/focus-keeping-press'
import { preventMiddleButtonDefault } from '../strip/middle-button-default-guard'
import { TAB_LABEL_WIDTH_CLASSES } from '../strip/tab-width-rules'
import { useTabStripActivation } from '../strip/tab-strip-activation'
import { useTabStripSlotProps } from '../strip/use-tab-strip-slot-props'

/** Paired-client pages have no unified tab: expose presence and close without persisted ordering, pinning or drag actions. */
export default function ClientHostedBrowserTab({
  row,
  isActive,
  onActivate,
  onClose
}: {
  row: ClientHostedBrowserRow
  isActive: boolean
  onActivate: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const slotProps = useTabStripSlotProps(row.browserPageId, isActive)
  const { onPointerDown: onClosePointerDown } = useTabStripActivation({
    onActivate,
    onShiftClick: onClose
  })
  const loading = row.loading && !row.hostAbsent
  const PageIcon = loading ? Loader2 : Laptop
  const label = getClientHostedBrowserRowLabel(row, t)
  const hostDescription = describeClientHostedBrowserRowHost(row, t)

  return (
    <div {...slotProps}>
      <TabHoverCard
        title={label}
        programName={t('tabHoverCard.browser', 'Browser')}
        icon={<Laptop className="size-4" />}
        description={hostDescription}
      >
        <div
          data-closes-on-middle-click
          data-client-hosted-browser-row-id={row.browserPageId}
          className={`w-full group relative flex h-pill cursor-pointer select-none items-center px-2 text-xs ${getTabRootStateClasses(isActive)}`}
          onPointerDown={(event) => {
            if (isTabCloseClick(event)) {
              onClosePointerDown(event)
            } else if (event.button !== 1) {
              onActivate()
            }
          }}
          onMouseDown={(event) => {
            if (event.button === 1) {
              event.preventDefault()
            }
          }}
          onMouseUp={preventMiddleButtonDefault}
          onAuxClick={(event) => {
            if (event.button === 1) {
              event.preventDefault()
              event.stopPropagation()
              onClose()
            }
          }}
        >
          <PageIcon
            className={`mr-1 size-3 shrink-0 ${loading ? 'motion-safe:animate-spin' : ''} ${row.hostAbsent ? 'text-muted-foreground' : 'text-blue-500'}`}
            aria-hidden
          />
          <span className={`${TAB_LABEL_WIDTH_CLASSES} mr-1`}>{label}</span>
          <button
            type="button"
            aria-label={t('browser.clientHosted.hostRowClose', 'Close hosted page')}
            className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-sm ${
              isActive
                ? 'text-muted-foreground hover:bg-muted hover:text-foreground'
                : INACTIVE_TAB_CLOSE_BUTTON_CLASSES
            }`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation()
              onClose()
            }}
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      </TabHoverCard>
    </div>
  )
}
