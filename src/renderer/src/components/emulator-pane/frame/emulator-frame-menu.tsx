import { RectangleVertical } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { EmulatorFrameRadioGroup, type EmulatorFrameSelection } from './emulator-frame-radio-group'

type EmulatorFrameMenuProps = EmulatorFrameSelection & { className?: string }

export function EmulatorFrameMenu({ frame, onFrameChange, className }: EmulatorFrameMenuProps) {
  const t = useTranslate()
  const label = t('emulator.frame.label', 'Device frame')
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="icon-toolbar"
              className={className}
              aria-label={label}
            >
              <RectangleVertical className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>{label}</DropdownMenuLabel>
        <EmulatorFrameRadioGroup frame={frame} onFrameChange={onFrameChange} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
