import { Loader2, Sparkles, Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import type { NativeChatComposerControl } from './NativeChatComposerToolbar'

export type RewriteMode = 'setup' | 'rewrite' | 'cancel' | 'undo'

function PromptRewriteButton({ mode, run }: { mode: RewriteMode; run: () => void }) {
  const t = useTranslate()
  const shortcut = useOptionalShortcutLabel('chat.rewritePrompt')
  const label =
    mode === 'cancel'
      ? t('components.native-chat.composer.cancelRewrite', 'Cancel enhancement')
      : mode === 'undo'
        ? t('components.native-chat.composer.undoRewrite', 'Restore original wording')
        : mode === 'setup'
          ? t('components.native-chat.composer.setupRewrite', 'Set up prompt enhancement')
          : t('keybindings.title.chatRewritePrompt', 'Enhance prompt')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          className="pointer-coarse:size-11"
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            if (event.detail < 2) {
              run()
            }
          }}
        >
          {mode === 'cancel' ? (
            <Loader2 className="size-4 animate-spin" />
          ) : mode === 'undo' ? (
            <Undo2 className="size-4" />
          ) : (
            <Sparkles className="size-4" />
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label} {shortcut}
      </TooltipContent>
    </Tooltip>
  )
}

export function promptRewriteControl(
  mode: RewriteMode,
  run: () => void
): NativeChatComposerControl {
  return {
    id: 'rewrite',
    priority: mode === 'cancel' || mode === 'undo' ? 4 : 1,
    content: <PromptRewriteButton mode={mode} run={run} />,
    overflow: (close) => (
      <PromptRewriteButton
        mode={mode}
        run={() => {
          close()
          run()
        }}
      />
    )
  }
}
