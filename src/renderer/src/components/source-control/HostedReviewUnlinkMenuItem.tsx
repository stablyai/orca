import type { JSX } from 'react'
import { Unlink } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

type HostedReviewUnlinkMenuItemProps = {
  reviewLabel: string
  reviewIdentifier: string
  providerLabel: string
  disabled?: boolean
  /** Dims the row but keeps it reachable, so hover and keyboard both show why it is off. */
  disabledReason?: string
  /** The panel the reason stays inside. */
  boundary?: Element | null
  onSelect: () => void
}

export function HostedReviewUnlinkMenuItem({
  reviewLabel,
  reviewIdentifier,
  providerLabel,
  disabled = false,
  disabledReason,
  boundary,
  onSelect
}: HostedReviewUnlinkMenuItemProps): JSX.Element {
  const t = useTranslate()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <DropdownMenuItem
          disabled={disabled}
          // Passed only with a reason: an undefined value would erase the one `disabled` sets.
          {...(disabledReason ? { 'aria-disabled': true } : {})}
          onSelect={disabledReason ? (event) => event.preventDefault() : onSelect}
        >
          <Unlink className="size-3.5" />
          {t(
            'auto.components.HostedReviewUnlinkMenuItem.label',
            'Unlink {{value0}} from workspace',
            { value0: reviewLabel }
          )}
        </DropdownMenuItem>
      </TooltipTrigger>
      {disabledReason ? (
        <TooltipContent
          side="bottom"
          collisionBoundary={boundary}
          collisionPadding={4}
          className="max-w-(--radix-tooltip-content-available-width) wrap-anywhere"
        >
          {disabledReason}
        </TooltipContent>
      ) : (
        <TooltipContent side="left" sideOffset={8} className="max-w-72 text-pretty">
          {t(
            'auto.components.HostedReviewUnlinkMenuItem.description',
            'Orca will hide {{value0}} {{value1}} details for this workspace. The {{value0}} and branch on {{value2}} won’t be changed.',
            { value0: reviewLabel, value1: reviewIdentifier, value2: providerLabel }
          )}
        </TooltipContent>
      )}
    </Tooltip>
  )
}
