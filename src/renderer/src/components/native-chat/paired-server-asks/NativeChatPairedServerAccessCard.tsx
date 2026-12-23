import { useRef } from 'react'
import { Info, Loader2, Server } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { SecuritySurface } from '@/components/ui/security-surface'
import { useApprovalCardFrameClasses } from '../prompts/native-chat-approval-card-frame'
import { useNativeChatPromptCardFocus } from '../prompts/use-native-chat-prompt-card-focus'
import type { PairedServerAskDecision } from './use-paired-server-ask-decisions'

/** One prompt for a whole paired server, raised off the pane, with nothing the server wrote. */
export function NativeChatPairedServerAccessCard({
  serverName,
  submitting,
  onDecide
}: {
  serverName: string | null | undefined
  submitting: PairedServerAskDecision | undefined
  onDecide: (decision: PairedServerAskDecision) => void
}): React.JSX.Element {
  const t = useTranslate()
  const cardRef = useRef<HTMLDivElement>(null)
  // Never takes focus; keeps a held Enter or Space from answering.
  useNativeChatPromptCardFocus(cardRef, false)
  const frame = useApprovalCardFrameClasses({ stacked: true, joined: false, quiet: true })
  const server = serverName || t('bots.needs.pairedAskThisServer', 'this server')
  const title = t(
    'components.native-chat.pairedServerAsk.accessTitle',
    'Let {{server}} message your bots?',
    { server }
  )
  const aboutLabel = t('components.native-chat.pairedServerAsk.about', 'About this request')
  const choices = [
    {
      decision: 'once',
      label: t('components.native-chat.pairedServerAsk.once', 'Allow once'),
      effect: t('components.native-chat.pairedServerAsk.onceEffect', 'Deliver this message'),
      variant: 'default'
    },
    {
      decision: 'allow',
      label: t('components.native-chat.pairedServerAsk.alwaysAllow', 'Always allow'),
      effect: t(
        'components.native-chat.pairedServerAsk.alwaysAllowEffect',
        'Deliver all from {{server}}',
        { server }
      ),
      variant: 'secondary-pill'
    },
    {
      decision: 'not_now',
      label: t('components.native-chat.pairedServerAsk.deny', 'Deny'),
      effect: t('components.native-chat.pairedServerAsk.denyEffect', 'Drop this message'),
      variant: 'ghost-muted'
    }
  ] as const
  return (
    <SecuritySurface>
      <div className={frame.outer}>
        <div className={frame.gutter}>
          <div className={`@container ${frame.column}`}>
            <Popover>
              <PopoverAnchor asChild>
                <div
                  ref={cardRef}
                  role="group"
                  aria-label={title}
                  data-native-chat-approval-card="true"
                  className="grid w-full grid-cols-[auto_minmax(0,1fr)] gap-2 rounded-[12px] border border-[color-mix(in_srgb,var(--status-warning)_45%,var(--border))] bg-card p-3 shadow-[0_1px_2px_rgba(0,0,0,0.05),0_6px_18px_rgba(0,0,0,0.09)] @sm:gap-x-2.5 dark:bg-[color-mix(in_srgb,var(--foreground)_7.5%,var(--card))] dark:shadow-[0_2px_6px_rgba(0,0,0,0.3),0_8px_22px_rgba(0,0,0,0.4)]"
                >
                  {/* Mixed here, not --status-warning-text: that one resolves against a theme's foreground. */}
                  <span className="flex h-5 w-4 items-center justify-center text-[color-mix(in_srgb,var(--status-warning)_70%,var(--foreground))] @sm:size-7 @sm:rounded-lg @sm:bg-status-warning/16 dark:text-status-warning">
                    <Server className="size-4" aria-hidden />
                  </span>
                  <p className="self-center text-sm leading-5 font-semibold wrap-anywhere text-foreground">
                    {title}
                    <PopoverTrigger asChild>
                      <Button
                        variant="ghost-muted-disclosure"
                        size="icon-xs"
                        aria-label={aboutLabel}
                        className="-my-1 ml-0.5 align-middle"
                      >
                        <Info className="size-3.5" />
                      </Button>
                    </PopoverTrigger>
                  </p>
                  <div className="col-start-2 flex flex-wrap gap-1.5">
                    {choices.map(({ decision, label, variant }) => (
                      <Button
                        key={decision}
                        variant={variant}
                        size="toolbar"
                        disabled={submitting !== undefined}
                        onClick={() => onDecide(decision)}
                      >
                        {submitting === decision ? (
                          <Loader2 className="size-3.5 animate-spin" aria-hidden />
                        ) : null}
                        {label}
                      </Button>
                    ))}
                  </div>
                </div>
              </PopoverAnchor>
              <PopoverContent
                tone="security"
                side="top"
                align="start"
                alignOffset={12}
                aria-label={aboutLabel}
                className="w-75 max-w-[calc(var(--radix-popover-trigger-width)-1.5rem)]"
              >
                <div className="p-1.5 text-xs wrap-anywhere">
                  <p>
                    {t(
                      'components.native-chat.pairedServerAsk.aboutBody',
                      'An agent on {{server}} sent one of your bots a message. It’s waiting for you.',
                      { server }
                    )}
                  </p>
                  <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
                    {choices.map(({ decision, label, effect }) => (
                      <div key={decision} className="contents">
                        <dt className="font-semibold">{label}</dt>
                        <dd className="text-muted-foreground">{effect}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              </PopoverContent>
            </Popover>
          </div>
        </div>
      </div>
    </SecuritySurface>
  )
}
