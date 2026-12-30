import React from 'react'
import { RefreshCw, Sparkles, Square } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

export function CommitMessageComposer({
  rows,
  commitMessage,
  disabled,
  busy,
  onCommitMessageChange,
  describedBy,
  showGenerate,
  isGenerating,
  onCancelGenerate,
  isGenerateDisabled,
  onGenerate,
  generateTooltip
}: {
  rows: number
  commitMessage: string
  disabled: boolean
  busy: boolean
  onCommitMessageChange: (message: string) => void
  describedBy: string
  showGenerate: boolean
  isGenerating: boolean
  onCancelGenerate: () => void
  isGenerateDisabled: boolean
  onGenerate: () => void
  generateTooltip?: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="relative">
      <textarea
        rows={rows}
        value={commitMessage}
        disabled={disabled}
        // Chromium drops the focus of a disabled field, so running work only locks it.
        readOnly={busy}
        aria-busy={busy}
        onChange={(e) => onCommitMessageChange(e.target.value)}
        placeholder={t('auto.components.right.sidebar.SourceControl.0d0a8359d3', 'Message')}
        aria-label={t('auto.components.right.sidebar.SourceControl.b94112eb9e', 'Commit message')}
        aria-describedby={describedBy || undefined}
        // Reserve Generate icon space and pin disabled borders so Chromium cannot wash out the field outline.
        className={`scrollbar-sleek-follow mt-0.5 min-h-14 w-full resize-none appearance-none rounded-md border border-input bg-background shadow-xs px-2 py-1.5 text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring read-only:cursor-not-allowed disabled:cursor-not-allowed disabled:border-input disabled:bg-background disabled:text-foreground disabled:shadow-xs dark:bg-input/30 dark:disabled:bg-input/30 ${
          showGenerate ? 'pr-8' : ''
        }`}
      />
      {showGenerate &&
        (isGenerating ? (
          // CSS hover/focus swaps the generation spinner for a cancel square without React state.
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={() => onCancelGenerate()}
                aria-label={t(
                  'auto.components.right.sidebar.SourceControl.ddc1fbd690',
                  'Stop generating commit message'
                )}
                className="group absolute right-1.5 top-1.5 inline-flex size-5 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:bg-destructive/10 focus-visible:text-destructive focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-destructive/40"
              >
                <RefreshCw className="size-3.5 animate-spin group-hover:hidden group-focus-visible:hidden" />
                <Square className="hidden size-3.5 fill-current group-hover:block group-focus-visible:block" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="left" sideOffset={6}>
              {t(
                'auto.components.right.sidebar.SourceControl.37a81f29ad',
                'Generating commit message. Click to stop.'
              )}
            </TooltipContent>
          </Tooltip>
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-disabled={isGenerateDisabled}
                onClick={(event) => {
                  if (isGenerateDisabled) {
                    event.preventDefault()
                    return
                  }
                  onGenerate()
                }}
                aria-label={t(
                  'auto.components.right.sidebar.SourceControl.461575b9bc',
                  'Generate commit message with AI'
                )}
                className={cn(
                  'absolute right-1.5 top-1.5 inline-flex size-5 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                  isGenerateDisabled &&
                    'cursor-not-allowed opacity-40 hover:bg-transparent hover:text-muted-foreground'
                )}
              >
                <Sparkles className="size-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="left" sideOffset={6}>
              {generateTooltip ??
                t('auto.components.right.sidebar.SourceControl.b16b8f0e4b', 'ai commit msg')}
            </TooltipContent>
          </Tooltip>
        ))}
    </div>
  )
}
