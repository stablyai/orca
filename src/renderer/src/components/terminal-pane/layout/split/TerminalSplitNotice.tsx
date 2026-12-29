import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { NoticeCloseButton } from '@/components/ui/notice-close-button'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'

let markingNoticeSeen = false

export function notifyEqualizedTerminalSplit(): void {
  const { settings } = useAppStore.getState()
  if (
    markingNoticeSeen ||
    // Not normalizeAgentDefaultSurface: it reads settings that have not loaded as Terminal UI.
    settings?.agentDefaultSurface !== 'terminal' ||
    !settings.terminalEqualizeSplitsNoticePending ||
    settings.terminalEqualizeSplits === false
  ) {
    return
  }
  markingNoticeSeen = true
  void appStoreActions
    .updateSettings({ terminalEqualizeSplitsNoticePending: false })
    .finally(() => {
      markingNoticeSeen = false
    })
  toast.custom((id) => <TerminalSplitNotice onDismiss={() => toast.dismiss(id)} />, {
    id: 'terminal-equalize-splits',
    duration: Infinity,
    closeButton: false,
    unstyled: true
  })
}

function TerminalSplitNotice({ onDismiss }: { onDismiss: () => void }): React.JSX.Element | null {
  const t = useTranslate()
  const [saving, setSaving] = useState(false)
  const inTerminalUi = useAppStoreKey(
    'settings',
    (settings) => settings?.agentDefaultSurface === 'terminal'
  )

  useEffect(() => {
    if (!inTerminalUi) {
      onDismiss()
    }
  }, [inTerminalUi, onDismiss])

  async function turnOff(): Promise<void> {
    if (saving) {
      return
    }
    setSaving(true)
    try {
      await appStoreActions.updateSettingsOrThrow({ terminalEqualizeSplits: false })
      onDismiss()
    } catch {
      setSaving(false)
      toast.error(
        t(
          'components.settings.TerminalInteraction.equalizeSplitsFailed',
          'Could not turn off equal terminal splits.'
        )
      )
    }
  }

  if (!inTerminalUi) {
    return null
  }
  return (
    <div
      data-toast-card
      className="relative ml-auto w-[min(336px,var(--width))] rounded-lg border border-(--notice-border) bg-(--notice-surface) text-sm text-popover-foreground shadow-notice"
    >
      <NoticeCloseButton label={t('common.close', 'Close')} onClick={onDismiss} />
      <PaneMiniature />
      <div className="px-4.5 pt-3.5 pb-4.5">
        <div role="status" className="leading-5 [overflow-wrap:anywhere]">
          <p className="font-semibold">
            {t(
              'components.settings.TerminalInteraction.equalizeSplitsNotice',
              'Panes now share space equally'
            )}
          </p>
          <p className="mt-0.5 text-(--notice-description)">
            {t(
              'components.settings.TerminalInteraction.equalizeSplitsNoticeBody',
              'Split or close one and the rest adjust.'
            )}
          </p>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="mt-3.5"
          // Native disabled would drop keyboard focus if the save fails.
          aria-disabled={saving}
          aria-busy={saving}
          onClick={() => void turnOff()}
        >
          {t('components.settings.TerminalInteraction.turnOff', 'Turn off')}
        </Button>
      </div>
    </div>
  )
}

// Output line widths per pane; the first line is the prompt.
const MINIATURE_PANES = [
  ['w-[46%]', 'w-[72%]', 'w-[58%]', 'w-[34%]'],
  ['w-[38%]', 'w-[64%]', 'w-[80%]', 'w-1/2'],
  ['w-[52%]']
]

// The pane is the notice surface pushed away from its ink, so the lines read in every theme.
function PaneMiniature(): React.JSX.Element {
  return (
    <div
      aria-hidden="true"
      className="relative h-23 overflow-hidden rounded-t-[calc(var(--radius)-1px)] bg-[radial-gradient(120%_130%_at_50%_0,color-mix(in_srgb,var(--popover-foreground)_11%,var(--notice-surface)),var(--notice-surface)_78%)] [mask-image:linear-gradient(#000_70%,transparent)]"
    >
      <div className="absolute inset-x-4.5 top-4.5 flex h-35 flex-col overflow-hidden rounded-t-md bg-[color-mix(in_srgb,oklch(from_var(--popover-foreground)_calc((0.6_-_l)*999)_0_0)_82%,var(--notice-surface))] shadow-[0_14px_28px_-6px_rgb(0_0_0/0.34)] ring-1 ring-popover-foreground/17">
        <div className="flex h-[15px] shrink-0 items-center gap-1 bg-worktree-sidebar px-[5px]">
          <span className="h-[7px] w-8.5 rounded-[3px] bg-worktree-sidebar-foreground/24" />
          <span className="h-[7px] w-6 rounded-[3px] bg-worktree-sidebar-foreground/9" />
        </div>
        <div className="flex flex-1">
          {MINIATURE_PANES.map(([prompt, ...output], index) => (
            <div
              key={prompt}
              className="min-w-0 flex-1 space-y-[11px] border-popover-foreground/26 pt-2 pl-2 not-first:border-l-2"
            >
              <div className={`h-[3px] rounded-full bg-popover-foreground/62 ${prompt}`} />
              {output.map((width) => (
                <div
                  key={width}
                  className={`h-[3px] rounded-full bg-popover-foreground/26 ${width}`}
                />
              ))}
              {index === MINIATURE_PANES.length - 1 && (
                <div className="h-[9px] w-[5px] rounded-[1px] bg-popover-foreground" />
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
