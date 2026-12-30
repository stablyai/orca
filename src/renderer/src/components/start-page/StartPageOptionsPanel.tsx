import type { ComponentProps, ReactNode } from 'react'
import { ChevronLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { ComposerNameRow } from '../new-workspace/composer/ComposerNameRow'
import {
  PROPERTY_KEY_CLASS,
  PROPERTY_ROW_CLASS
} from '../new-workspace/composer/composer-property-row-classes'

/** A new workspace's other choices, in place of the list they were opened from. */
export function StartPageOptionsPanel({
  onBack,
  children
}: {
  onBack: () => void
  children: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      data-start-page-options=""
      role="group"
      aria-label={t('startPage.newWorkspaceOptions', 'New workspace options')}
      // Less the popover's border, or the header would scroll out by as much.
      className="flex max-h-[calc(var(--radix-popover-content-available-height)-2px)] flex-col"
    >
      <Button
        type="button"
        variant="ghost-inset"
        // The chevron and the name stand where the list has its icons and names.
        size="menu-header"
        className="w-full shrink-0"
        onClick={onBack}
      >
        <ChevronLeft
          aria-label={t('common.back', 'Back')}
          className="size-3.5 text-muted-foreground"
        />
        {t('startPage.newWorkspace', 'New workspace')}
      </Button>
      <div className="@container scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-3.5 py-1">
        {children}
      </div>
    </div>
  )
}

export function StartPageOptionsFields({
  basePicker,
  children,
  ...name
}: ComponentProps<typeof ComposerNameRow> & {
  basePicker: ReactNode
  children: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <ComposerNameRow {...name} />
      {basePicker ? (
        <div className={PROPERTY_ROW_CLASS}>
          <span className={PROPERTY_KEY_CLASS}>{t('startPage.startFrom', 'Start from')}</span>
          {basePicker}
        </div>
      ) : null}
      {children}
    </>
  )
}
