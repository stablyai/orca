import React from 'react'
import { Box, Boxes, ChevronDown, Network, Plus, Server } from 'lucide-react'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { RunTargetRow } from './RunTargetComboboxRow'
import {
  getEphemeralVmLabel,
  getRecipeDetail,
  getRecipeSubmenuItemKey,
  RUN_TARGET_ADD_REMOTE_SERVER_ITEM,
  RUN_TARGET_ADD_SSH_HOST_ITEM,
  type EphemeralVmRecipeOption
} from './run-target-options'
import { COMBOBOX_POPOVER_SURFACE } from '../type-ahead/type-ahead-combobox-styles'
import type { WslHostDistro } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import {
  useWslHostsAcceptNewWork,
  useWslHostsPaused
} from '@/runtime/hosts/wsl/use-wsl-hosts-enabled'
import { getWslHostsPausedShortLabel } from '@/components/sidebar/host-admission/wsl/wsl-host-row-status'
import { WslDistroSubmenuRow } from './WslDistroSubmenuRow'
import { pointerHeadsFor, useDelayedSubmenuClose } from './use-delayed-submenu-close'

/** How long a pointer may cross other Add host rows on its way into the WSL list. */
const WSL_CLOSE_DELAY_MS = 200
const SUBMENU_CONTENT = cn('w-72 p-1', COMBOBOX_POPOVER_SURFACE)

/** Add host's "WSL distro" row, armed like the other Add host rows. */
export const RUN_TARGET_ADD_WSL_DISTRO_ITEM = 'add-wsl-distro'

/** The nested WSL distro list's state: closed, opened by hover, or opened from the keyboard. */
export type WslDistroListOpenedBy = 'pointer' | 'keyboard' | null

/** Keyboard/pointer arm inside a submenu; the combobox input points `aria-activedescendant` at it. */
export type RunTargetSubmenuArm = {
  /** The submenu listbox id, so the input can list it in `aria-controls`. */
  listId: string
  armedItemKey: string | null
  optionIdFor: (key: string) => string
  onArmItem: (key: string | null) => void
}

/** Keeps the keyboard-armed submenu row visible in a long list. */
function useScrollArmedIntoView(arm: RunTargetSubmenuArm): void {
  const { armedItemKey, optionIdFor } = arm
  React.useEffect(() => {
    if (armedItemKey) {
      document.getElementById(optionIdFor(armedItemKey))?.scrollIntoView({ block: 'nearest' })
    }
  }, [armedItemKey, optionIdFor])
}

const SUBMENU_LIST = 'max-h-72 overflow-y-auto scrollbar-sleek'

/** The "Per-Workspace Environment" row and its nested recipe list. */
export function RecipesSubmenuRow({
  open,
  onOpenChange,
  armed,
  armedInSubmenu,
  optionId,
  recipes,
  selectedRecipeId,
  submenuArm,
  onArm,
  onSelectRecipe
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  armed: boolean
  /** Keyboard focus is inside this submenu; the parent keeps a lighter fill. */
  armedInSubmenu: boolean
  optionId: string
  recipes: readonly EphemeralVmRecipeOption[]
  selectedRecipeId: string | null
  submenuArm: RunTargetSubmenuArm
  onArm: () => void
  onSelectRecipe: (recipeId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  useScrollArmedIntoView(submenuArm)
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor asChild>
        <div>
          <RunTargetRow
            icon={<Boxes className="size-3.5 shrink-0 text-muted-foreground" />}
            label={getEphemeralVmLabel(t)}
            detail={t(
              'auto.components.NewWorkspaceComposerCard.customEnvironmentsHint',
              'Create a workspace from an orca.yaml recipe'
            )}
            armed={armed}
            armedInSubmenu={armedInSubmenu}
            current={selectedRecipeId !== null && recipes.some((r) => r.id === selectedRecipeId)}
            optionId={optionId}
            submenu
            onArm={onArm}
            onCommit={() => onOpenChange(true)}
          />
        </div>
      </PopoverAnchor>
      <PopoverContent
        side="right"
        align="start"
        sideOffset={6}
        className={SUBMENU_CONTENT}
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        {/* Hover arms like a native menu; leaving keeps the arm so keyboard users keep their place. */}
        <div
          id={submenuArm.listId}
          role="listbox"
          aria-label={getEphemeralVmLabel(t)}
          className={SUBMENU_LIST}
        >
          {recipes.map((recipe) => {
            const key = getRecipeSubmenuItemKey(recipe.id)
            return (
              <RunTargetRow
                key={recipe.id}
                icon={<Box className="size-3.5 shrink-0 text-muted-foreground" />}
                label={recipe.name}
                detail={getRecipeDetail(recipe, t)}
                armed={submenuArm.armedItemKey === key}
                current={recipe.id === selectedRecipeId}
                optionId={submenuArm.optionIdFor(key)}
                onArm={() => submenuArm.onArmItem(key)}
                onCommit={() => onSelectRecipe(recipe.id)}
              />
            )
          })}
        </div>
      </PopoverContent>
    </Popover>
  )
}

/** Pin Add host so scrolling, filtering and empty results cannot hide it. */
export function AddHostSubmenuRow({
  open,
  onOpenChange,
  armed,
  armedInSubmenu,
  optionId,
  submenuArm,
  onArm,
  onAddSshHost,
  onAddRemoteServer,
  onAddWslDistro,
  wslOpenedBy,
  onWslOpenedByChange,
  onWslReturnFocus
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  armed: boolean
  armedInSubmenu: boolean
  optionId: string
  submenuArm: RunTargetSubmenuArm
  onArm: () => void
  onAddSshHost?: () => void
  onAddRemoteServer?: () => void
  /** Sets up a distro found on this PC; shown only where WSL hosts take new work (Windows, setting on). */
  onAddWslDistro?: (distro: WslHostDistro) => void
  /** Whether the nested WSL distro list is open, and how. The picker owns it: its input's keys
   *  (ArrowRight/Enter on the armed row) open the list, and it closes with Add host. */
  wslOpenedBy: WslDistroListOpenedBy
  onWslOpenedByChange: React.Dispatch<React.SetStateAction<WslDistroListOpenedBy>>
  /** Back from a keyboard-opened distro list: focus returns to the picker's input. */
  onWslReturnFocus: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const wslAcceptsNewWork = useWslHostsAcceptNewWork()
  const wslPaused = useWslHostsPaused()
  const showWsl = Boolean(onAddWslDistro) && wslAcceptsNewWork
  const wslOpen = open && showWsl && wslOpenedBy !== null
  // A pointer heading diagonally for a lower distro crosses SSH and Remote; close only if it stays.
  const closeWsl = React.useCallback(() => onWslOpenedByChange(null), [onWslOpenedByChange])
  const { schedule: scheduleWslClose, cancel: keepWslOpen } = useDelayedSubmenuClose(
    closeWsl,
    WSL_CLOSE_DELAY_MS
  )
  // While the pointer keeps closing in on the open list, its close waits (a light safe triangle).
  const lastPointer = React.useRef<{ x: number; y: number } | null>(null)
  const headingForWsl = React.useRef(false)
  const trackPointer = (event: React.MouseEvent): void => {
    const to = { x: event.clientX, y: event.clientY }
    const list = document.querySelector('[data-wsl-distro-menu]')?.getBoundingClientRect()
    headingForWsl.current = Boolean(
      list && lastPointer.current && pointerHeadsFor(list, lastPointer.current, to)
    )
    lastPointer.current = to
  }
  const armOther = (key: string): void => {
    submenuArm.onArmItem(key)
    if (headingForWsl.current) {
      keepWslOpen()
    }
    scheduleWslClose()
  }
  const addHostLabel = t('auto.components.NewWorkspaceComposerCard.addHost', 'Add host')
  useScrollArmedIntoView(submenuArm)
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor asChild>
        <div
          role="option"
          id={optionId}
          aria-selected={armed}
          // `option` supports aria-haspopup but not aria-expanded; the submenu is a listbox.
          aria-haspopup="listbox"
          data-armed={armed || undefined}
          data-run-target-add-host="true"
          onMouseDown={(event) => event.preventDefault()}
          onMouseMove={onArm}
          onClick={() => onOpenChange(true)}
          className={cn(
            'flex h-9 shrink-0 cursor-default items-center gap-2 border-t border-border px-3 text-sm',
            armed &&
              (armedInSubmenu
                ? 'bg-accent/30 ring-1 ring-inset ring-border'
                : 'bg-accent text-accent-foreground')
          )}
        >
          <span className="flex w-4 shrink-0 items-center justify-center">
            <Plus className="size-3.5 text-muted-foreground" />
          </span>
          <span className="truncate">{addHostLabel}</span>
          <span className="ml-auto flex shrink-0 items-center">
            <ChevronDown className="size-3.5 -rotate-90 text-muted-foreground" />
          </span>
        </div>
      </PopoverAnchor>
      <PopoverContent
        side="right"
        align="end"
        sideOffset={6}
        className={SUBMENU_CONTENT}
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <div
          id={submenuArm.listId}
          role="listbox"
          aria-label={addHostLabel}
          className={SUBMENU_LIST}
          onMouseMoveCapture={trackPointer}
        >
          {showWsl && onAddWslDistro ? (
            <WslDistroSubmenuRow
              optionId={submenuArm.optionIdFor(RUN_TARGET_ADD_WSL_DISTRO_ITEM)}
              open={wslOpen}
              focusOnOpen={wslOpenedBy === 'keyboard'}
              onOpenChange={(next) => onWslOpenedByChange(next ? (wslOpenedBy ?? 'pointer') : null)}
              armed={submenuArm.armedItemKey === RUN_TARGET_ADD_WSL_DISTRO_ITEM || wslOpen}
              onArm={() => submenuArm.onArmItem(RUN_TARGET_ADD_WSL_DISTRO_ITEM)}
              onHoverOpen={() => {
                keepWslOpen()
                submenuArm.onArmItem(RUN_TARGET_ADD_WSL_DISTRO_ITEM)
                onWslOpenedByChange((current) => current ?? 'pointer')
              }}
              onKeyboardOpen={() => {
                keepWslOpen()
                onWslOpenedByChange('keyboard')
              }}
              onPointerEnterList={keepWslOpen}
              onReturnFocus={onWslReturnFocus}
              onPickDistro={onAddWslDistro}
            />
          ) : null}
          {onAddSshHost ? (
            <RunTargetRow
              icon={<Server className="size-3.5 shrink-0 text-muted-foreground" />}
              label={t('auto.components.NewWorkspaceComposerCard.addSshHost', 'Add SSH host')}
              detail={t(
                'auto.components.NewWorkspaceComposerCard.addSshHostHint',
                'Use an existing machine over SSH'
              )}
              armed={submenuArm.armedItemKey === RUN_TARGET_ADD_SSH_HOST_ITEM}
              current={false}
              stacked
              optionId={submenuArm.optionIdFor(RUN_TARGET_ADD_SSH_HOST_ITEM)}
              onArm={() => armOther(RUN_TARGET_ADD_SSH_HOST_ITEM)}
              onCommit={onAddSshHost}
            />
          ) : null}
          {onAddRemoteServer ? (
            <RunTargetRow
              icon={<Network className="size-3.5 shrink-0 text-muted-foreground" />}
              label={t(
                'auto.components.NewWorkspaceComposerCard.addRemoteOrcaServerSentence',
                'Add remote Orca server'
              )}
              detail={t(
                'auto.components.NewWorkspaceComposerCard.connectOrcaOnAnotherComputer',
                'Connect to Orca on another computer'
              )}
              armed={submenuArm.armedItemKey === RUN_TARGET_ADD_REMOTE_SERVER_ITEM}
              current={false}
              stacked
              optionId={submenuArm.optionIdFor(RUN_TARGET_ADD_REMOTE_SERVER_ITEM)}
              onArm={() => armOther(RUN_TARGET_ADD_REMOTE_SERVER_ITEM)}
              onCommit={onAddRemoteServer}
            />
          ) : null}
          {onAddWslDistro && !wslAcceptsNewWork && wslPaused ? (
            <p className="px-2 py-1.5 text-2xs text-muted-foreground">
              {getWslHostsPausedShortLabel(t)}
            </p>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  )
}
