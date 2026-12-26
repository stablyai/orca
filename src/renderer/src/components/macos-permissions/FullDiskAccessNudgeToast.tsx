import { useId } from 'react'
import { Button } from '@/components/ui/button'
import { NoticeCloseButton } from '@/components/ui/notice-close-button'
import { useTranslate } from '@/i18n/use-translate'

type FullDiskAccessNudgeToastProps = {
  promptCount: number
  onEnable: () => void
  onClose: () => void
  onDontShowAgain: () => void
}

function StackedPromptsIllustration({ promptCount }: { promptCount: number }): React.JSX.Element {
  return (
    <div className="relative h-[58px] w-[74px] shrink-0" aria-hidden="true">
      <div className="absolute top-[3px] left-[9px] h-[39px] w-[55px] -rotate-[5deg] rounded-[7px] border border-foreground/10 bg-muted/65 shadow-2xs" />
      <div className="absolute top-[8px] left-[5px] h-[39px] w-[55px] rotate-[2.5deg] rounded-[7px] border border-foreground/12 bg-muted/90 shadow-2xs" />
      <div className="absolute top-[14px] left-[2px] flex h-[41px] w-[58px] flex-col gap-[4px] rounded-[7px] border border-foreground/15 bg-background px-[7px] pt-[7px] shadow-sm dark:border-foreground/18">
        <span className="h-[3.5px] w-[32px] rounded-full bg-foreground/35" />
        <span className="h-[2.5px] w-[22px] rounded-full bg-muted-foreground/45" />
        <div className="absolute right-[6px] bottom-[6px] flex items-center gap-[3px]">
          <span className="h-[8px] w-[14px] rounded-[3px] bg-muted-foreground/20" />
          <span className="h-[8px] w-[18px] rounded-[3px] bg-callout-note shadow-2xs" />
        </div>
      </div>
      <span className="absolute top-0 right-0 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-status-warning px-[5px] text-center text-3xs leading-none font-bold tabular-nums text-black shadow-xs ring-2 ring-popover">
        {promptCount}
      </span>
    </div>
  )
}

export function FullDiskAccessNudgeToast({
  promptCount,
  onEnable,
  onClose,
  onDontShowAgain
}: FullDiskAccessNudgeToastProps): React.JSX.Element {
  const t = useTranslate()
  const titleId = useId()
  const countId = useId()
  const subtitleId = useId()
  const hasRepeatedPrompts = promptCount > 1

  return (
    <div
      role="group"
      aria-labelledby={titleId}
      aria-describedby={hasRepeatedPrompts ? `${countId} ${subtitleId}` : subtitleId}
      className="@container relative w-[26rem] max-w-full rounded-lg border border-border bg-popover px-3.5 py-3.5 text-popover-foreground shadow-floating"
    >
      <NoticeCloseButton
        label={t('auto.hooks.useMacosTccPromptNotice.close', 'Close')}
        onClick={onClose}
      />
      <div className="flex items-center gap-4">
        <StackedPromptsIllustration promptCount={promptCount} />
        <div className="min-w-0">
          <div id={titleId} className="text-[13.5px] leading-snug font-semibold">
            {t('auto.hooks.useMacosTccPromptNotice.fileAccessTitle', 'macOS asked for file access')}
          </div>
          {hasRepeatedPrompts ? (
            <span id={countId} className="sr-only">
              {t(
                'auto.hooks.useMacosTccPromptNotice.titleMany',
                'macOS showed {{count}} file prompts',
                { count: promptCount }
              )}
            </span>
          ) : null}
          <p id={subtitleId} className="mt-1 text-[12.5px] leading-snug text-muted-foreground">
            {t(
              'auto.hooks.useMacosTccPromptNotice.subtitle',
              'Full Disk Access can reduce these prompts.'
            )}
          </p>
        </div>
      </div>
      {/* Why: on a roomy card, indent by illustration width + gap so the actions start
          under the title; below a 20rem content box that indent would overflow, so stack.
          Each property is set only by a container variant so late-loaded utility sheets
          cannot win a base-vs-variant tie. */}
      <div className="mt-3 flex flex-wrap gap-x-2 gap-y-1.5 @[20rem]:ml-[90px] @[20rem]:items-center @max-[20rem]:flex-col @max-[20rem]:items-start">
        <button
          type="button"
          className="rounded-sm text-xs text-muted-foreground underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
          onClick={onDontShowAgain}
        >
          {t('auto.hooks.useMacosTccPromptNotice.dismiss', "Don't show again")}
        </button>
        {/* Why: Button is nowrap/shrink-0 by default; let the label wrap rather than overflow. */}
        <Button
          variant="default"
          size="sm"
          className="h-auto min-h-8 max-w-full whitespace-normal"
          onClick={onEnable}
        >
          {t('auto.hooks.useMacosTccPromptNotice.enable', 'Turn on Full Disk Access')}
        </Button>
      </div>
    </div>
  )
}
