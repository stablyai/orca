import { Fragment } from 'react'
import { X } from 'lucide-react'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { useShortcutKeyComboDetails } from '@/lib/keyboard/useShortcutLabel'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { PaneCard } from '../panel/PaneCard'
import { keepFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { LandingChooser } from './LandingChooser'

/** Fills an empty split pane so the user picks what opens there; each action creates into this group. */
export function SplitPaneLanding({
  worktreeId,
  groupId,
  autoFocus,
  onClosePane,
  header
}: {
  worktreeId: string
  groupId: string
  autoFocus: boolean
  /** Absent when this is the workspace's only pane. */
  onClosePane: (() => void) | undefined
  /** Context shown above the card, e.g. that this workspace's tabs are in other windows. */
  header?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const closePaneLabel = t('components.tabGroup.splitPaneLanding.closePane', 'Close pane')
  const tabCloseShortcutCombos = useShortcutKeyComboDetails('tab.close')
  // Why: the tab-close binding closes only a marked split landing (isSplitLandingGroup), not an all-tabs-elsewhere pane.
  const closesWithTabShortcut =
    useAppStoreEntry('splitLandingGroupIds', groupId) === worktreeId &&
    worktreeId !== FLOATING_TERMINAL_WORKTREE_ID
  const closePaneShortcutCombos = closesWithTabShortcut ? tabCloseShortcutCombos : []

  return (
    <PaneCard className="absolute inset-0" surfaceClassName="bg-background">
      <div className="order-2 min-h-0 flex-1 overflow-auto scrollbar-sleek">
        <div
          className={
            onClosePane
              ? 'flex min-h-full w-full flex-col items-center justify-center gap-6 px-4 pt-4 pb-10'
              : 'flex min-h-full w-full flex-col items-center justify-center gap-6 px-4 py-10'
          }
        >
          {header}
          <LandingChooser
            worktreeId={worktreeId}
            groupId={groupId}
            autoFocus={autoFocus}
            requireEmptyGroup
          />
        </div>
      </div>
      {onClosePane ? (
        <div className="order-1 flex h-6 shrink-0 items-center justify-end pr-0.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost-muted-inset"
                size="icon-xs"
                aria-label={closePaneLabel}
                // Why: focusing this pane first would hand focus to its sibling, not the pane the user was in.
                {...keepFocusPressProps}
                onClick={onClosePane}
                // Why: guard IME composition and key repeats so Enter/Space closes once.
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    if (isImeCompositionKeyDown(event)) {
                      event.stopPropagation()
                      return
                    }
                    event.preventDefault()
                    event.stopPropagation()
                    if (!event.repeat) {
                      onClosePane()
                    }
                  }
                }}
              >
                <X className="size-3" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" align="end" sideOffset={4}>
              <span className="inline-flex items-center gap-1.5">
                <span>{closePaneLabel}</span>
                {closePaneShortcutCombos.map((shortcut, index) => (
                  <Fragment key={JSON.stringify([shortcut.keys, shortcut.doubleTap])}>
                    {index > 0 ? <span>{', '}</span> : null}
                    <ShortcutKeyCombo
                      keys={shortcut.keys}
                      doubleTap={shortcut.doubleTap}
                      size="compact"
                    />
                  </Fragment>
                ))}
              </span>
            </TooltipContent>
          </Tooltip>
        </div>
      ) : null}
    </PaneCard>
  )
}
