import React, { useId } from 'react'
import { Check, ChevronDown, Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { AUTOMATION_EDITOR_SECTION_LABEL_CLASS } from '../automation-page-parts'
import { useExpandablePrompt } from './use-expandable-prompt'

export function AutomationPromptDisclosure({ prompt }: { prompt: string }): React.JSX.Element {
  const t = useTranslate()
  const contentId = useId()
  const { canCopy, copyText, status: copyStatus } = useClipboardTextCopyFeedback(prompt)
  const copyLabel =
    copyStatus === 'copied'
      ? t('auto.components.automations.AutomationPromptDisclosure.copied', 'Copied')
      : copyStatus === 'failed'
        ? t('auto.components.automations.AutomationPromptDisclosure.copyFailed', 'Copy failed')
        : t('auto.components.automations.AutomationPromptDisclosure.copyPrompt', 'Copy prompt')

  const { bodyRef, toggleRef, setPromptElement, expanded, clamped, overflows, toggleExpanded } =
    useExpandablePrompt()

  return (
    <section className="min-w-0 rounded-lg border border-border/60">
      <div className="flex items-center justify-between gap-3 border-b border-border/60 py-1.5 pr-2 pl-4">
        <h3 className={AUTOMATION_EDITOR_SECTION_LABEL_CLASS}>
          {t('auto.components.automations.AutomationEditorDialog.058c23cb3f', 'Prompt')}
        </h3>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={copyLabel}
              disabled={!canCopy}
              onClick={() => void copyText()}
            >
              {copyStatus === 'copied' ? <Check /> : <Copy />}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {copyLabel}
          </TooltipContent>
        </Tooltip>
      </div>
      <div className="relative min-w-0 px-4 py-3">
        <div ref={bodyRef} className="overflow-hidden">
          <p
            ref={setPromptElement}
            id={contentId}
            tabIndex={-1}
            className={cn(
              'max-w-[80ch] select-text whitespace-pre-wrap text-sm leading-relaxed text-foreground [overflow-wrap:anywhere] focus-visible:outline-none',
              clamped && 'line-clamp-8'
            )}
          >
            {prompt}
          </p>
        </div>
        <div
          className={cn(
            'pointer-events-none absolute inset-x-0 bottom-3 h-10 bg-gradient-to-t from-background to-transparent transition-opacity duration-150 motion-reduce:transition-none',
            overflows && !expanded ? 'opacity-100' : 'opacity-0'
          )}
          aria-hidden="true"
        />
      </div>
      {overflows || expanded ? (
        <div className="border-t border-border/60 px-2 py-1">
          <Button
            ref={toggleRef}
            type="button"
            variant="ghost"
            size="xs"
            aria-expanded={expanded}
            aria-controls={contentId}
            onClick={toggleExpanded}
          >
            {expanded
              ? t('auto.components.automations.AutomationPromptDisclosure.showLess', 'Show less')
              : t('auto.components.automations.AutomationPromptDisclosure.showMore', 'Show more')}
            <ChevronDown
              className={cn(
                'transition-transform motion-reduce:transition-none',
                expanded && 'rotate-180'
              )}
            />
          </Button>
        </div>
      ) : null}
    </section>
  )
}
