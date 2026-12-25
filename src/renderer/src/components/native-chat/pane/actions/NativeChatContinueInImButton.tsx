// Compact pane-header control for continuing a native Bot chat in a paired Feishu / Lark DM topic.
import { ChevronDown, Loader2, Send } from 'lucide-react'
import { LarkIcon } from '@/components/icons/LarkIcon'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../../shared/bot-types'
import {
  useContinueInImState,
  type ContinueImBrandKind,
  type ContinueImTarget
} from './use-continue-in-im-state'

function targetActionCopy(t: ReturnType<typeof useTranslate>, kind: ContinueImBrandKind) {
  if (kind === 'lark') {
    return {
      label: t('bots.chats.continueInIm.actionLarkIntl', 'Continue in Lark'),
      menuTitle: t('bots.chats.continueInIm.targetLark', 'Lark'),
      tooltip: t(
        'bots.chats.continueInIm.tooltipLarkIntl',
        'Send a summary anchor card to your paired Lark DM topic and sync this chat.'
      )
    }
  }
  return {
    label: t('bots.chats.continueInIm.actionFeishu', 'Continue in Feishu'),
    menuTitle: t('bots.chats.continueInIm.targetFeishu', 'Feishu'),
    tooltip: t(
      'bots.chats.continueInIm.tooltipFeishu',
      'Send a summary anchor card to your paired Feishu DM topic and sync this chat.'
    )
  }
}

function syncedCopy(t: ReturnType<typeof useTranslate>, kind: ContinueImBrandKind) {
  if (kind === 'lark') {
    return {
      label: t('bots.chats.continueInIm.syncedLarkIntl', 'Synced · Lark'),
      tooltip: t(
        'bots.chats.continueInIm.syncedLarkIntlTooltip',
        'This chat is already synced to a Lark topic.'
      )
    }
  }
  return {
    label: t('bots.chats.continueInIm.syncedFeishu', 'Synced · Feishu'),
    tooltip: t(
      'bots.chats.continueInIm.syncedFeishuTooltip',
      'This chat is already synced to a Feishu topic.'
    )
  }
}

function targetMenuItemSubtitle(
  target: ContinueImTarget,
  duplicateKindCount: number
): string | undefined {
  if (target.subtitle) {
    return target.subtitle
  }
  if (duplicateKindCount > 1) {
    return target.appId.slice(-6)
  }
  return undefined
}

function NativeChatContinueInImControl({
  syncedBrandKind,
  targets,
  submitting,
  onContinue
}: {
  syncedBrandKind: ContinueImBrandKind | null
  targets: readonly ContinueImTarget[]
  submitting: boolean
  onContinue: (target: ContinueImTarget) => void
}): React.JSX.Element | null {
  const t = useTranslate()

  if (syncedBrandKind) {
    const { label, tooltip } = syncedCopy(t, syncedBrandKind)
    return (
      <span className="mr-1.5 inline-flex shrink-0 items-center">
        <Tooltip>
          <TooltipTrigger asChild>
            <Badge variant="dot" aria-label={label}>
              <span className="size-1.5 shrink-0 rounded-full bg-status-success" aria-hidden />
              <LarkIcon className="size-3 shrink-0" aria-hidden />
              <span>{label}</span>
            </Badge>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {tooltip}
          </TooltipContent>
        </Tooltip>
      </span>
    )
  }

  if (targets.length === 0) {
    return null
  }

  if (targets.length === 1) {
    const target = targets[0]!
    const { label, tooltip } = targetActionCopy(t, target.kind)
    return (
      <span className="mr-1.5 inline-flex shrink-0 items-center">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="send-notes-sm"
              disabled={submitting}
              aria-label={label}
              onClick={(event) => {
                event.stopPropagation()
                onContinue(target)
              }}
            >
              {submitting ? (
                <Loader2 className="size-3 shrink-0 animate-spin" aria-hidden />
              ) : (
                <LarkIcon className="size-3 shrink-0" aria-hidden />
              )}
              <span>{label}</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {tooltip}
          </TooltipContent>
        </Tooltip>
      </span>
    )
  }

  const menuLabel = t('bots.chats.continueInIm.actionChoose', 'Continue in IM')
  const kindCounts = new Map<ContinueImBrandKind, number>()
  for (const entry of targets) {
    kindCounts.set(entry.kind, (kindCounts.get(entry.kind) ?? 0) + 1)
  }

  return (
    <span className="mr-1.5 inline-flex shrink-0 items-center">
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="send-notes-sm"
            disabled={submitting}
            aria-label={menuLabel}
            onClick={(event) => event.stopPropagation()}
          >
            {submitting ? (
              <Loader2 className="size-3 shrink-0 animate-spin" aria-hidden />
            ) : (
              <Send className="size-3 shrink-0" aria-hidden />
            )}
            <span>{menuLabel}</span>
            <ChevronDown className="size-3 shrink-0" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" sideOffset={4}>
          {targets.map((target) => {
            const { menuTitle } = targetActionCopy(t, target.kind)
            const subtitle = targetMenuItemSubtitle(target, kindCounts.get(target.kind) ?? 1)
            return (
              <DropdownMenuItem key={target.id} onSelect={() => onContinue(target)}>
                <LarkIcon className="size-3.5 shrink-0" aria-hidden />
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="shrink-0">{menuTitle}</span>
                  {subtitle ? (
                    <span className="truncate text-xs text-muted-foreground">{subtitle}</span>
                  ) : null}
                </span>
              </DropdownMenuItem>
            )
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  )
}

export function NativeChatContinueInImButton({
  bot,
  sessionId
}: {
  bot: Bot
  sessionId: string
}): React.JSX.Element | null {
  const { link, syncedBrandKind, targets, submitting, continueInTarget } = useContinueInImState(
    bot,
    sessionId
  )
  if (link && !syncedBrandKind) {
    return null
  }
  return (
    <NativeChatContinueInImControl
      syncedBrandKind={syncedBrandKind}
      targets={targets}
      submitting={submitting}
      onContinue={(target) => void continueInTarget(target)}
    />
  )
}
