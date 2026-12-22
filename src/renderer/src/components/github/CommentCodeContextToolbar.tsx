import React from 'react'
import { ArrowDown, ArrowUp, Braces, UndoDot } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { CommentCodeContextLineUpdate } from '@/components/github/comment-code-context-state'
import type { PrCommentCodeContext } from '@/components/github/pr-comment-code-context'

const CODE_CONTEXT_EXPAND_STEP = 5

export function CommentCodeContextRange({
  path,
  context
}: {
  path: string
  context: Pick<PrCommentCodeContext, 'commentFrom' | 'commentTo' | 'from' | 'to'>
}): React.JSX.Element {
  const t = useTranslate()
  const { commentFrom, commentTo, from, to } = context
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <span className="truncate font-mono">{path}</span>
      <span className="shrink-0 font-mono">
        L{from}
        {to !== from
          ? t('auto.components.GitHubItemDialog.d1c0dad471', '-L{{value0}}', {
              value0: to
            })
          : ''}
      </span>
      {(from !== commentFrom || to !== commentTo) && (
        <span className="shrink-0 font-mono text-muted-foreground/70">
          {t('auto.components.GitHubItemDialog.bd7be7b1fd', 'comment L')}
          {commentFrom}
          {commentTo !== commentFrom
            ? t('auto.components.GitHubItemDialog.d1c0dad471', '-L{{value0}}', {
                value0: commentTo
              })
            : ''}
        </span>
      )}
    </div>
  )
}

export function CommentCodeContextControls({
  context,
  expanded,
  setContextBefore,
  setContextAfter
}: {
  context: PrCommentCodeContext
  expanded: boolean
  setContextBefore: (update: CommentCodeContextLineUpdate) => void
  setContextAfter: (update: CommentCodeContextLineUpdate) => void
}): React.JSX.Element {
  const t = useTranslate()
  const {
    totalLines,
    commentFrom,
    commentTo,
    blockRange,
    shouldUseBlockRange,
    canExpandAbove,
    canExpandBelow,
    canExpandBlock
  } = context
  return (
    <ButtonGroup
      className="text-muted-foreground"
      aria-label={t('auto.components.GitHubItemDialog.d43736d09c', 'Code context controls')}
    >
      {expanded && (
        <CodeContextButton
          label={t('auto.components.GitHubItemDialog.b1574e8ac2', 'Reset code context')}
          onClick={() => {
            setContextBefore(0)
            setContextAfter(0)
          }}
        >
          <UndoDot className="size-3.5" />
        </CodeContextButton>
      )}
      <CodeContextButton
        label={t(
          'auto.components.GitHubItemDialog.307c98e8e3',
          'Show {{value0}} more lines above',
          { value0: CODE_CONTEXT_EXPAND_STEP }
        )}
        tooltip={t('auto.components.GitHubItemDialog.5664681624', 'Show more lines above')}
        disabled={!canExpandAbove}
        onClick={() =>
          setContextBefore((current) =>
            Math.min(current + CODE_CONTEXT_EXPAND_STEP, commentFrom - 1)
          )
        }
      >
        <ArrowUp className="size-3.5" />
      </CodeContextButton>
      <CodeContextButton
        label={t(
          'auto.components.GitHubItemDialog.showMoreLinesBelow',
          'Show {{value0}} more lines below',
          { value0: CODE_CONTEXT_EXPAND_STEP }
        )}
        tooltip={t('auto.components.GitHubItemDialog.06c06e58ba', 'Show more lines below')}
        disabled={!canExpandBelow}
        onClick={() =>
          setContextAfter((current) =>
            Math.min(current + CODE_CONTEXT_EXPAND_STEP, totalLines - commentTo)
          )
        }
      >
        <ArrowDown className="size-3.5" />
      </CodeContextButton>
      <CodeContextButton
        label={
          shouldUseBlockRange
            ? t(
                'auto.components.github.CommentCodeContext.showSurroundingCodeBlock',
                'Show surrounding code block'
              )
            : t(
                'auto.components.github.CommentCodeContext.showNearbyCodeContext',
                'Show nearby code context'
              )
        }
        disabled={!canExpandBlock}
        onClick={() => {
          setContextBefore((current) =>
            Math.max(current, Math.max(0, commentFrom - blockRange.startLine))
          )
          setContextAfter((current) =>
            Math.max(current, Math.max(0, blockRange.endLine - commentTo))
          )
        }}
      >
        <Braces className="size-3.5" />
      </CodeContextButton>
    </ButtonGroup>
  )
}

function CodeContextButton({
  label,
  tooltip = label,
  disabled,
  onClick,
  children
}: {
  label: string
  tooltip?: string
  disabled?: boolean
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="icon-xs"
          className="size-7 border-border/55 bg-background/35 text-muted-foreground shadow-none hover:bg-accent hover:text-accent-foreground"
          disabled={disabled}
          onClick={() => onClick()}
          aria-label={label}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{tooltip}</TooltipContent>
    </Tooltip>
  )
}
