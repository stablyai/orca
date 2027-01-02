import { useRef, useState } from 'react'
import {
  Camera,
  CircleDot,
  Ellipsis,
  Link,
  Loader2,
  Power,
  RectangleVertical,
  RotateCcw,
  RotateCw,
  Vibrate,
  Volume1,
  Volume2,
  Wrench
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { EmulatorPlatform, EmulatorRotateDirection } from '../session/emulator-rotation'
import {
  EmulatorKeyboardSubmenu,
  type EmulatorKeyboardControls
} from '../input/emulator-keyboard-submenu'
import {
  EmulatorFrameRadioGroup,
  type EmulatorFrameSelection
} from '../frame/emulator-frame-radio-group'
import { EmulatorOpenUrlForm } from './emulator-open-url-form'

export type EmulatorDeviceActions = {
  /** A screenshot or shake is in progress. */
  busy: boolean
  /** Undefined where the device can't be shaken, such as a physical phone. */
  onShake?: () => void
  onScreenshot: () => void
  onRotate: (direction?: EmulatorRotateDirection) => void
  onButton: (name: string) => void
  onOpenUrl: (url: string) => Promise<string | null>
  /** iOS only; asks before it restarts anything. */
  onRepairInput?: () => void
}

type EmulatorMoreActionsMenuProps = {
  platform: EmulatorPlatform
  isWatch: boolean
  hasActionButton: boolean
  disabled: boolean
  actions: EmulatorDeviceActions
  keyboard: EmulatorKeyboardControls
  frameSelection: EmulatorFrameSelection
}

export function EmulatorMoreActionsMenu({
  platform,
  isWatch,
  hasActionButton,
  disabled,
  actions,
  keyboard,
  frameSelection
}: EmulatorMoreActionsMenuProps) {
  const t = useTranslate()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [urlFormOpen, setUrlFormOpen] = useState(false)
  // Opening the menu takes focus, which ends the capture; closing it gives the capture back.
  const resumeCaptureRef = useRef(false)
  const [resumeCapture, setResumeCapture] = useState(false)
  const changeResumeCapture = (resume: boolean): void => {
    resumeCaptureRef.current = resume
    setResumeCapture(resume)
  }
  // An open menu belongs to the device it was opened for; an attach can swap the pane to another.
  const [openedFor, setOpenedFor] = useState(keyboard.deviceId)
  if (menuOpen && openedFor !== keyboard.deviceId) {
    setMenuOpen(false)
  }
  const handleMenuOpenChange = (open: boolean): void => {
    if (open) {
      setOpenedFor(keyboard.deviceId)
      changeResumeCapture(keyboard.captureRef.current?.active === true)
    }
    setMenuOpen(open)
  }
  const label = t('emulator.actions.more', 'More actions')
  return (
    <Popover open={urlFormOpen} onOpenChange={setUrlFormOpen}>
      <DropdownMenu modal={false} open={menuOpen} onOpenChange={handleMenuOpenChange}>
        {/* Both anchor below the button and would overlap. */}
        <Tooltip open={menuOpen || urlFormOpen ? false : undefined}>
          <PopoverAnchor asChild>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button
                  ref={triggerRef}
                  type="button"
                  variant="outline"
                  size="icon-toolbar"
                  disabled={disabled || actions.busy}
                  aria-busy={actions.busy}
                  aria-label={label}
                >
                  {actions.busy ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Ellipsis className="size-3.5" />
                  )}
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
          </PopoverAnchor>
          <TooltipContent side="bottom" sideOffset={4}>
            {label}
          </TooltipContent>
        </Tooltip>
        <DropdownMenuContent
          align="end"
          onInteractOutside={(event) => {
            // A click elsewhere takes the keyboard with it.
            if (!(event.target instanceof Node && triggerRef.current?.contains(event.target))) {
              resumeCaptureRef.current = false
            }
          }}
          onCloseAutoFocus={(event) => {
            // The link form takes focus; giving it back to the button would close the form.
            if (urlFormOpen) {
              event.preventDefault()
            } else if (resumeCaptureRef.current && openedFor === keyboard.deviceId) {
              event.preventDefault()
              keyboard.captureRef.current?.start()
            }
          }}
        >
          <DropdownMenuItem onSelect={actions.onScreenshot}>
            <Camera />
            {t('emulator.actions.screenshot', 'Take screenshot')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setUrlFormOpen(true)}>
            <Link />
            {t('emulator.actions.openUrl', 'Open URL…')}
          </DropdownMenuItem>
          <EmulatorKeyboardSubmenu
            isAndroid={platform === 'android'}
            controls={keyboard}
            capture={resumeCapture}
            onCaptureChange={changeResumeCapture}
          />
          <DropdownMenuSeparator />
          {isWatch ? (
            // Reachable here too when the frame, and its buttons, are hidden.
            <>
              <DropdownMenuItem onSelect={() => actions.onButton('side-button')}>
                <Power />
                {t('emulator.hardware.sideButton', 'Side button')}
              </DropdownMenuItem>
              {hasActionButton && (
                // serve-sim's name for the Ultra's Action button.
                <DropdownMenuItem onSelect={() => actions.onButton('left-side-button')}>
                  <CircleDot />
                  {t('emulator.hardware.actionButton', 'Action button')}
                </DropdownMenuItem>
              )}
            </>
          ) : (
            <>
              <DropdownMenuItem onSelect={() => actions.onRotate('left')}>
                <RotateCcw />
                {t('emulator.actions.rotateLeft', 'Rotate left')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => actions.onRotate('right')}>
                <RotateCw />
                {t('emulator.actions.rotateRight', 'Rotate right')}
              </DropdownMenuItem>
            </>
          )}
          {actions.onShake && (
            <DropdownMenuItem onSelect={actions.onShake}>
              <Vibrate />
              {t('emulator.actions.shake', 'Shake')}
            </DropdownMenuItem>
          )}
          {actions.onRepairInput && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={actions.onRepairInput}>
                <Wrench />
                {t('emulator.repair.open', 'Repair input…')}
              </DropdownMenuItem>
            </>
          )}
          {platform === 'android' && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => actions.onButton('volume_up')}>
                <Volume2 />
                {t('emulator.actions.volumeUp', 'Volume up')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => actions.onButton('volume_down')}>
                <Volume1 />
                {t('emulator.actions.volumeDown', 'Volume down')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => actions.onButton('power')}>
                <Power />
                {t('emulator.actions.power', 'Power button (lock or wake)')}
              </DropdownMenuItem>
            </>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <RectangleVertical />
              {t('emulator.frame.label', 'Device frame')}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <EmulatorFrameRadioGroup {...frameSelection} />
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuContent>
      </DropdownMenu>
      <PopoverContent
        align="end"
        aria-label={t('emulator.actions.openUrl', 'Open URL…')}
        className="w-80 max-w-[calc(100vw-2rem)]"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          // A click elsewhere already moved focus there.
          if (!document.activeElement || document.activeElement === document.body) {
            triggerRef.current?.focus()
          }
        }}
      >
        <EmulatorOpenUrlForm onOpenUrl={actions.onOpenUrl} onOpened={() => setUrlFormOpen(false)} />
      </PopoverContent>
    </Popover>
  )
}
