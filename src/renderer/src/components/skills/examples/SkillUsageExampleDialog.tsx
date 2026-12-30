import { Fragment } from 'react'
import { Check, Copy, type LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import type { SkillUsageExample } from '@/lib/skills/examples/skill-usage-example'
import { useTranslate } from '@/i18n/use-translate'

function SkillUsageExamplePromptText(props: {
  prompt: string
  slashCommand: string
}): React.JSX.Element {
  const { prompt, slashCommand } = props
  const parts = prompt.split(slashCommand)

  if (parts.length === 1) {
    return <>{prompt}</>
  }

  return (
    <>
      {parts.map((part, index) => (
        <Fragment key={index}>
          {part}
          {index < parts.length - 1 ? (
            <span className="font-semibold text-foreground">{slashCommand}</span>
          ) : null}
        </Fragment>
      ))}
    </>
  )
}

export function SkillUsageExampleDialog(props: {
  example: SkillUsageExample
  // Highlight the supplied slash command so readers know which skill to invoke.
  slashCommand: string
  icon?: LucideIcon
  open: boolean
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { example, slashCommand, icon: Icon, open, onOpenChange } = props

  const { copyText, status } = useClipboardTextCopyFeedback(open ? example.prompt : '', {
    onCopyError: (error) =>
      toast.error(
        error instanceof Error
          ? error.message
          : t(
              'auto.components.settings.SkillUsageExampleDialog.copyFailed',
              'Failed to copy prompt.'
            )
      )
  })
  const CopyIcon = status === 'copied' ? Check : Copy
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="flush"
        scrollable
        className="flex flex-col overflow-hidden sm:max-w-[560px]"
      >
        <div className="shrink-0 px-6 pt-6 pr-14">
          <DialogHeader className="gap-3">
            <div className="flex items-start gap-3">
              {Icon ? (
                <div className="flex size-9 shrink-0 items-center justify-center rounded-md border border-border/70 bg-muted/30 text-muted-foreground">
                  <Icon className="size-4" />
                </div>
              ) : null}
              <div className="min-w-0 space-y-1.5">
                <DialogTitle className="text-base leading-snug">{example.title}</DialogTitle>
                <DialogDescription className="text-xs leading-relaxed">
                  {example.summary}
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek px-6">
          <div className="group relative my-5 rounded-md border border-border/70 bg-editor-surface shadow-xs">
            <p className="px-3 py-3 pr-11 font-mono text-[12px] leading-relaxed text-foreground">
              <SkillUsageExamplePromptText prompt={example.prompt} slashCommand={slashCommand} />
            </p>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="absolute top-2 right-2 shrink-0 opacity-70 transition-opacity group-hover:opacity-100"
              aria-label={t(
                'auto.components.settings.SkillUsageExampleDialog.copyExampleAria',
                'Copy {{value0}} example prompt',
                { value0: example.title }
              )}
              onClick={() => void copyText()}
            >
              <CopyIcon className="size-3.5" />
            </Button>
          </div>
        </div>

        <span role="status" className="sr-only">
          {status === 'copied' &&
            t(
              'auto.components.settings.SkillUsageExampleDialog.copiedPrompt',
              'Copied example prompt.'
            )}
        </span>
        <div className="shrink-0 border-t border-border/60 bg-muted/10 px-6 py-4">
          <DialogFooter>
            <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              {t('auto.components.settings.SkillUsageExampleDialog.done', 'Done')}
            </Button>
            <Button type="button" size="sm" onClick={() => void copyText()}>
              <CopyIcon className="size-4" />
              {t('auto.components.settings.SkillUsageExampleDialog.copyPrompt', 'Copy prompt')}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  )
}
