import { ArrowLeft } from 'lucide-react'
import { Button } from '../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'

export function SettingsBackButton({
  label,
  onBack
}: {
  label: string
  onBack: () => void
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="secondary"
          size="icon-round"
          aria-label={label}
          onClick={onBack}
        >
          <ArrowLeft />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

export function SettingsSubpageHeading({
  title,
  ...back
}: React.ComponentProps<typeof SettingsBackButton> & { title: string }): React.JSX.Element {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <SettingsBackButton {...back} />
      <h2 className="min-w-0 text-2xl font-semibold leading-tight wrap-anywhere">{title}</h2>
    </div>
  )
}
