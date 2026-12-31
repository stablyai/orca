import { useRef } from 'react'
import { Info, Loader2, ShieldQuestion } from 'lucide-react'
import { Trans } from 'react-i18next'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { SecuritySurface } from '@/components/ui/security-surface'
import { useReadBeforePress } from '../prompts/use-read-before-press'
import { useApprovalCardFrameClasses } from '../prompts/native-chat-approval-card-frame'
import { useNativeChatPromptCardFocus } from '@/lib/text-input/focus/use-native-chat-prompt-card-focus'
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
  const answersRef = useRef<HTMLDivElement>(null)
  // Never takes focus; keeps a held Enter or Space from answering.
  useNativeChatPromptCardFocus(cardRef, false)
  const wasRead = useReadBeforePress(answersRef)
  const frame = useApprovalCardFrameClasses({ stacked: true, joined: false, quiet: true })
  const server = serverName || t('bots.needs.pairedAskThisServer', 'this server')
  const titleFor = (name: string): string =>
    t('components.native-chat.pairedServerAsk.accessTitle', 'Let {{server}} message your bots?', {
      server: name
    })
  const aboutLabel = t('components.native-chat.pairedServerAsk.about', 'About this request')
  const choices = [
    {
      decision: 'once',
      label: t('components.native-chat.pairedServerAsk.once', 'Allow once'),
      effect: t('components.native-chat.pairedServerAsk.onceEffect', 'Deliver this message')
    },
    {
      decision: 'allow',
      label: t('components.native-chat.pairedServerAsk.alwaysAllow', 'Always allow'),
      effect: t(
        'components.native-chat.pairedServerAsk.alwaysAllowEffect',
        'Deliver all from {{server}}',
        { server }
      )
    },
    {
      decision: 'not_now',
      label: t('components.native-chat.pairedServerAsk.deny', 'Deny'),
      effect: t('components.native-chat.pairedServerAsk.denyEffect', 'Drop this message')
    }
  ] as const
  return (
    <SecuritySurface>
      <div className={frame.outer}>
        <div className={frame.gutter}>
          <div className={frame.column}>
            <Popover>
              <PopoverAnchor asChild>
                <div
                  ref={cardRef}
                  role="group"
                  aria-label={titleFor(server)}
                  data-native-chat-approval-card="true"
                  className="grid w-full grid-cols-[auto_minmax(0,1fr)] gap-x-2 rounded-[12px] border border-border bg-card py-2.5 pr-2.5 pl-3 shadow-sm dark:border-foreground/10 dark:bg-[color-mix(in_srgb,var(--foreground)_7.5%,var(--card))]"
                >
                  {/* Mixed here, not --status-warning-text: that one resolves against a theme's foreground. */}
                  <ShieldQuestion
                    className="my-[5px] size-4.5 text-[color-mix(in_srgb,var(--status-warning)_90%,var(--foreground))] dark:text-status-warning [&>path:not(:first-child)]:stroke-card [&>path:not(:first-child)]:stroke-[2.6] [&>path:first-child]:fill-current"
                    aria-hidden
                  />
                  <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
                    {/* The info button is out of flow in the end padding, so it never wraps alone. */}
                    <p className="relative min-w-0 flex-auto py-1 pe-6.5 text-sm leading-5 wrap-anywhere text-foreground">
                      <Trans
                        i18n={i18n}
                        defaults={titleFor('<server/>')}
                        components={{ server: <strong className="font-semibold">{server}</strong> }}
                      />
                      <PopoverTrigger asChild>
                        <Button
                          variant="ghost-muted-disclosure"
                          size="icon-xs"
                          aria-label={aboutLabel}
                          className="absolute ms-0.5 -translate-y-0.5"
                        >
                          <Info className="size-3.5" />
                        </Button>
                      </PopoverTrigger>
                    </p>
                    <div ref={answersRef} className="flex flex-wrap gap-1.5">
                      {choices.map(({ decision, label }) => (
                        <Button
                          key={decision}
                          data-answers-request
                          variant={decision === 'once' ? 'default' : 'quiet-fill'}
                          size="toolbar"
                          disabled={submitting !== undefined}
                          onClick={(event) => wasRead(event) && onDecide(decision)}
                        >
                          {submitting === decision ? (
                            <Loader2 className="size-3.5 animate-spin" aria-hidden />
                          ) : null}
                          {label}
                        </Button>
                      ))}
                    </div>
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
