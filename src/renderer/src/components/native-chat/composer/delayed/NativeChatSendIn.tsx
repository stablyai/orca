import { useState } from 'react'
import { ArrowUp, Clock3, CornerDownRight, ListEnd } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { MAX_CHAT_DELAY_SECONDS } from '@/lib/agent-session/messaging/structured-delivery/delayed-chat-storage'
import { useNativeChatPickerFocusReturn } from '../focus/native-chat-picker-focus-return'
import type { NativeChatComposerSendIntent } from '../submit/native-chat-composer-send-intent'
import type { DelayedChatTarget } from '#shared/agent-session/requests/structured-agent-session-send-mutation'

export type SendInChoice = {
  target: DelayedChatTarget
  send: (intent: NativeChatComposerSendIntent) => void
}

export function NativeChatSendIn({
  choice,
  focusComposer
}: {
  choice: SendInChoice
  focusComposer?: () => void
}) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const { triggerRef, notePick, onInteractOutside, onCloseAutoFocus } =
    useNativeChatPickerFocusReturn(focusComposer, true)
  const title = t('chatTimer.sendIn', 'Send in…')
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              ref={triggerRef}
              type="button"
              variant="chat-ghost"
              size="icon-sm"
              className="pointer-coarse:size-11"
              aria-label={title}
            >
              <Clock3 className="size-4" />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {title}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        side="top"
        align="end"
        alignOffset={-42}
        sideOffset={64}
        collisionPadding={10}
        aria-label={title}
        onInteractOutside={onInteractOutside}
        onCloseAutoFocus={onCloseAutoFocus}
        wheelScroll
        className="w-72 max-w-[calc(100vw-1.5rem)]"
      >
        <DelayPicker
          key={choice.target.epoch}
          target={choice.target}
          pick={(delay) => {
            notePick()
            setOpen(false)
            choice.send({ delay })
          }}
        />
      </PopoverContent>
    </Popover>
  )
}

function DelayPicker({
  target,
  pick
}: {
  target: DelayedChatTarget
  pick: (delay: NonNullable<NativeChatComposerSendIntent['delay']>) => void
}) {
  const t = useTranslate()
  const delay = useChatDelay()
  const [steerTurn, setSteerTurn] = useState<string>()
  const changed = Boolean(steerTurn && steerTurn !== target.turnId)
  const send = (duration: number) => {
    if (!changed) {
      pick({
        ms: duration * 1000,
        target: {
          epoch: target.epoch,
          agent: target.agent,
          ...(steerTurn ? { turnId: steerTurn } : {})
        }
      })
    }
  }
  return (
    <div className="scrollbar-sleek flex max-h-(--radix-popover-content-available-height) flex-col gap-2.5 overflow-y-auto overscroll-contain p-3">
      <div className="text-sm font-medium">{t('chatTimer.sendIn', 'Send in…')}</div>
      <DelayFields delay={delay} send={send} disabled={changed} />
      {target.turnId || steerTurn ? (
        <div className="flex flex-col gap-1.5 border-t pt-2">
          <div className="text-xs text-muted-foreground">
            {t('chatTimer.busy', 'If the agent is busy')}
          </div>
          <ToggleGroup
            type="single"
            variant="segmented-card"
            density="compact"
            aria-label={t('chatTimer.busy', 'If the agent is busy')}
            value={steerTurn ? 'steer' : 'queue'}
            onValueChange={(value) => {
              if (value) {
                setSteerTurn(value === 'steer' ? target.turnId : undefined)
              }
            }}
          >
            <ToggleGroupItem value="queue">
              <ListEnd className="size-3.5" />
              {t('chatTimer.queue', 'Queue')}
            </ToggleGroupItem>
            <ToggleGroupItem value="steer" disabled={!target.turnId || changed}>
              <CornerDownRight className="size-3.5" />
              {t('chatTimer.steer', 'Steer')}
            </ToggleGroupItem>
          </ToggleGroup>
          <span className="text-xs text-muted-foreground">
            {changed
              ? t('chatTimer.changed', 'The turn changed. Choose Queue or reopen this menu.')
              : steerTurn
                ? t('chatTimer.inject', 'Guide this turn if it’s still running.')
                : t('chatTimer.wait', 'Wait behind other queued messages.')}
          </span>
        </div>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {t('chatTimer.lifetime', 'Saved on this device. Missed messages wait for your review.')}
      </p>
    </div>
  )
}

export function useChatDelay() {
  const [amount, setAmount] = useState('')
  const [unit, setUnit] = useState('min')
  const seconds = Number(amount) * (unit === 'min' ? 60 : 1)
  const valid = /^\d+$/.test(amount) && seconds >= 1 && seconds <= MAX_CHAT_DELAY_SECONDS

  function preset(duration: number) {
    setUnit(duration < 60 ? 'sec' : 'min')
    setAmount(String(duration < 60 ? duration : duration / 60))
  }
  return { amount, setAmount, unit, setUnit, seconds, valid, preset }
}

export function DelayFields({
  delay,
  send,
  disabled
}: {
  delay: ReturnType<typeof useChatDelay>
  send?: (seconds: number) => void
  disabled: boolean
}) {
  const t = useTranslate()
  const custom = t('chatTimer.custom', 'Custom delay')
  const { amount, setAmount, unit, setUnit, seconds, valid } = delay
  return (
    <>
      <div className="grid grid-cols-3 gap-1.5">
        {(
          [
            [15, t('chatTimer.short', '15 sec')],
            [300, t('chatTimer.medium', '5 min')],
            [1800, t('chatTimer.long', '30 min')]
          ] as const
        ).map(([time, label]) => (
          <Button
            type="button"
            key={time}
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() => {
              if (send) {
                send(time)
              } else {
                delay.preset(time)
              }
            }}
          >
            {label}
          </Button>
        ))}
      </div>
      <form
        className="flex items-center gap-1.5"
        onSubmit={(event) => {
          event.preventDefault()
          if (valid && send) {
            send(seconds)
          }
        }}
      >
        <Input
          aria-label={custom}
          placeholder={custom}
          inputMode="numeric"
          autoComplete="off"
          density="compact"
          className="h-8 min-w-0 flex-1"
          value={amount}
          aria-invalid={amount !== '' && !valid}
          onChange={(event) => setAmount(event.target.value)}
        />
        <ToggleGroup
          type="single"
          variant="segmented-pill"
          density="compact"
          aria-label={t('chatTimer.unit', 'Time unit')}
          value={unit}
          onValueChange={(value) => {
            if (value) {
              setUnit(value)
            }
          }}
        >
          <ToggleGroupItem value="sec">{t('chatTimer.seconds', 'sec')}</ToggleGroupItem>
          <ToggleGroupItem value="min">{t('chatTimer.minutes', 'min')}</ToggleGroupItem>
        </ToggleGroup>
        {send && (
          <Button
            type="submit"
            size="icon-sm"
            disabled={!valid || disabled}
            aria-label={t('chatTimer.start', 'Start timer')}
          >
            <ArrowUp className="size-4" />
          </Button>
        )}
      </form>
      {amount && !valid && (
        <p role="alert" className="text-xs text-destructive">
          {t('chatTimer.range', 'Enter a whole number from 1 second to 24 hours.')}
        </p>
      )}
    </>
  )
}
