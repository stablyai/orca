import React, { useCallback, useMemo } from 'react'
import { Popover, PopoverContent } from '@/components/ui/popover'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { isWithinComboboxRoot, useTypeAheadCombobox } from '../type-ahead/use-type-ahead-combobox'
import { COMBOBOX_POPOVER_SURFACE } from '../type-ahead/type-ahead-combobox-styles'
import {
  buildRunTargetRows,
  getRunTargetFieldText,
  getRunTargetCurrentRowKey,
  getRunTargetOptionId,
  RUN_TARGET_ADD_HOST_KEY,
  RUN_TARGET_MANAGE_HOSTS_KEY,
  type EphemeralVmRecipeOption,
  type RunTargetHostOption,
  type RunTargetSubmenu
} from './run-target-options'
import { AddHostSubmenuRow, type RunTargetSubmenuArm } from './RunTargetSubmenus'
import { RunTargetManageHostsRow } from './RunTargetManageHostsRow'
import {
  commitRunTargetSubmenuItem,
  handleWslDistroListKeys,
  useRunTargetComboboxSubmenus
} from './use-run-target-combobox-submenus'
import type { OrcaCloudRunTargetAccess } from '../orca-cloud-run-target-access'
import { getRunTargetOrcaCloudOffer, useRunTargetOrcaCloud } from '../use-run-target-orca-cloud'
import type { OrcaCloudAvailability } from '../../../../../shared/workspace-setup/orca-yaml-hook-types'
import { handleRunTargetKeyDown } from '../run-target-keyboard'
import { useRunTargetAddHostActions } from './use-run-target-add-host-actions'
import RunTargetRowList from './RunTargetRowList'
import RunTargetField from './RunTargetField'
import { HostListOverflowNote } from '@/components/host-picker/HostListOverflowNote'
import type { WslHostDistro } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'

type RunTargetComboboxProps = {
  hostOptions: readonly RunTargetHostOption[]
  selectedHostId: string | null
  recipes?: readonly EphemeralVmRecipeOption[]
  recipeValue?: string | null
  onRecipeChange?: (recipeId: string | null) => void
  onAddRemoteServer?: () => void
  onAddSshHost?: () => void
  /** A distro picked under Add host › WSL distro. */
  onAddWslDistro?: (distro: WslHostDistro) => void
  onManageHosts?: () => void
  onOpenChange?: (open: boolean) => void
  fieldName?: string
  errorId?: string
  emptyMessage?: string
  /** The chosen host's name loses its middle rather than its end when it doesn't fit. */
  truncateMiddle?: boolean
  disabled?: boolean
  /** Which edge of the field the menu lines up with. */
  align?: 'start' | 'end'
  /** Fixtures/tests pin the entitlement; otherwise it is read from billing while the picker is open. */
  orcaCloudAccess?: OrcaCloudRunTargetAccess
  /** From main: drives the sign-in/upsell row when there is no Orca Cloud recipe. */
  orcaCloudAvailability?: OrcaCloudAvailability
  /**
   * The composer's pick: Orca Cloud is selected even while the account needs setup, which then
   * happens on a page after Start. Without it, a blocked account's pick runs the fix instead.
   */
  onSelectOrcaCloud?: () => void
  /** Orca Cloud can't run this project (e.g. a multi-repo project): the row says why and can't be picked. */
  orcaCloudUnavailableReason?: string | null
}

const ROOT_ATTRIBUTE = 'data-run-target-combobox-root'
const NO_RECIPES: readonly EphemeralVmRecipeOption[] = []
const NON_DEFAULT_RUN_TARGET_KEYS: ReadonlySet<string> = new Set([RUN_TARGET_MANAGE_HOSTS_KEY])

/** Match project-picker navigation; Connect must not select its host, and recipe/Add host rows open nested lists. */
export default function RunTargetCombobox({
  hostOptions,
  selectedHostId,
  recipes = NO_RECIPES,
  recipeValue = null,
  onRecipeChange,
  onAddRemoteServer,
  onAddSshHost,
  onAddWslDistro,
  onManageHosts,
  onOpenChange,
  fieldName,
  errorId,
  emptyMessage,
  truncateMiddle,
  disabled = false,
  align = 'start',
  orcaCloudAccess: orcaCloudAccessOverride,
  orcaCloudAvailability = 'unavailable',
  onSelectOrcaCloud,
  orcaCloudUnavailableReason = null
}: RunTargetComboboxProps): React.JSX.Element {
  const t = useTranslate()

  const selectedHost = hostOptions.find((option) => option.id === selectedHostId) ?? null
  const selectedRecipe = recipes.find((recipe) => recipe.id === recipeValue) ?? null
  // Opening highlights the committed row, so only one row reads as chosen.
  const currentRowKey = getRunTargetCurrentRowKey(selectedRecipe, selectedHost)

  const hasAddHost = Boolean(onAddSshHost || onAddRemoteServer || onAddWslDistro)
  const hasManageHosts = Boolean(onManageHosts)
  const orcaCloudOffer = getRunTargetOrcaCloudOffer({
    recipes,
    availability: orcaCloudAvailability,
    override: orcaCloudAccessOverride
  })
  const orcaCloudOffered = orcaCloudOffer !== null
  const rowInputs = useMemo(
    () => ({ hostOptions, recipes, hasAddHost, hasManageHosts, orcaCloudOffered }),
    [hasAddHost, hasManageHosts, hostOptions, orcaCloudOffered, recipes]
  )
  const deriveRowKeys = useCallback(
    (query: string): string[] =>
      buildRunTargetRows({ ...rowInputs, query }).rows.map((row) => row.key),
    [rowInputs]
  )
  const combobox = useTypeAheadCombobox(deriveRowKeys, {
    nonDefaultKeys: NON_DEFAULT_RUN_TARGET_KEYS,
    initialKey: currentRowKey
  })
  const { query, setQuery, open, setOpen, armedKey, arm, moveArm, inputRef, listId, setListNode } =
    combobox

  const { rows, matchedRecipes, hiddenHostCount } = useMemo(
    () => buildRunTargetRows({ ...rowInputs, query }),
    [query, rowInputs]
  )
  const submenus = useRunTargetComboboxSubmenus(matchedRecipes, {
    onAddSshHost,
    onAddRemoteServer,
    onAddWslDistro
  })
  const { submenu, armedItemKey, openSubmenu, closeSubmenu, wslOpenedBy, setWslOpenedBy } = submenus
  const armedRow = armedKey === null ? null : (rows.find((row) => row.key === armedKey) ?? null)
  const committed = query.length === 0 && (selectedRecipe !== null || selectedHost !== null)

  // Closing also drops any open submenu, which the shared hook doesn't know about.
  const close = useCallback((): void => {
    combobox.close()
    closeSubmenu()
    if (open) {
      onOpenChange?.(false)
    }
  }, [closeSubmenu, combobox, onOpenChange, open])

  const openPicker = useCallback((): void => {
    if (!disabled && !open) {
      setOpen(true)
      onOpenChange?.(true)
    }
  }, [disabled, onOpenChange, open, setOpen])

  const selectHost = useCallback(
    (option: RunTargetHostOption): void => {
      if (!option.onSelect) {
        return
      }
      if (!option.keepOpen) {
        close()
      }
      option.onSelect()
      if (option.available) {
        onRecipeChange?.(null)
      }
    },
    [close, onRecipeChange]
  )

  const selectRecipe = useCallback(
    (recipeId: string): void => {
      onRecipeChange?.(recipeId)
      close()
    },
    [close, onRecipeChange]
  )

  const orcaCloud = useRunTargetOrcaCloud({
    recipes,
    offer: orcaCloudOffer,
    override: orcaCloudAccessOverride,
    open,
    close,
    selectRecipe,
    unavailable: Boolean(orcaCloudUnavailableReason),
    ...(onSelectOrcaCloud ? { onSelectOrcaCloud } : {})
  })

  const { addSshHost, addRemoteServer, addWslDistro } = useRunTargetAddHostActions({
    close,
    onAddSshHost,
    onAddRemoteServer,
    onAddWslDistro
  })

  const commitSubmenuItem = (key: string): void =>
    commitRunTargetSubmenuItem(key, {
      matchedRecipes,
      setWslOpenedBy,
      addSshHost,
      addRemoteServer,
      selectRecipe
    })

  const activate = useCallback(
    (key: string | null): void => {
      const row = rows.find((candidate) => candidate.key === key)
      if (!row) {
        return
      }
      if (row.kind === 'host') {
        selectHost(row.option)
        return
      }
      if (row.kind === 'orca-cloud') {
        orcaCloud.select(row.recipe)
        return
      }
      if (row.kind === 'manage-hosts') {
        close()
        onManageHosts?.()
        return
      }
      // Keyboard opening moves the arm into the submenu so arrows and Enter reach its rows.
      openSubmenu(row.kind === 'recipes' ? 'recipes' : 'add-host', true)
    },
    [close, onManageHosts, openSubmenu, orcaCloud, rows, selectHost]
  )

  const inSubmenu = submenu !== null && armedItemKey !== null
  const armRow = (key: string, nextSubmenu: RunTargetSubmenu | null): void => {
    arm(key)
    if (nextSubmenu === null) {
      closeSubmenu()
    } else if (submenu !== nextSubmenu) {
      openSubmenu(nextSubmenu, false)
    }
  }
  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (handleWslDistroListKeys(event, submenu, armedItemKey, setWslOpenedBy)) {
      return
    }
    handleRunTargetKeyDown(
      event,
      { open, query, submenu, armedItemKey, armedRow },
      {
        setOpen: (next) => (next ? openPicker() : close()),
        moveArm,
        moveItemArm: submenus.moveItemArm,
        armItemEdge: submenus.armItemEdge,
        activate,
        commitSubmenuItem,
        closeSubmenu,
        close
      }
    )
  }

  const handleOpenChange = useCallback(
    (next: boolean): void => {
      if (next) {
        openPicker()
        return
      }
      close()
    },
    [close, openPicker]
  )

  const optionIdFor = useCallback(
    (key: string): string => getRunTargetOptionId(listId, key),
    [listId]
  )
  const submenuArmFor = (which: RunTargetSubmenu): RunTargetSubmenuArm => ({
    listId: `${listId}-${which}`,
    armedItemKey: submenu === which ? armedItemKey : null,
    optionIdFor,
    onArmItem: submenus.armItem
  })
  const activeDescendantKey = inSubmenu ? armedItemKey : (armedRow?.key ?? null)
  const activeDescendantId = activeDescendantKey ? optionIdFor(activeDescendantKey) : undefined
  const addHostOptionId = optionIdFor(RUN_TARGET_ADD_HOST_KEY)
  const manageHostsOptionId = optionIdFor(RUN_TARGET_MANAGE_HOSTS_KEY)

  const field = getRunTargetFieldText(selectedRecipe, selectedHost, t)

  return (
    <Popover open={open && !disabled} onOpenChange={handleOpenChange}>
      <RunTargetField
        fieldName={fieldName}
        errorId={errorId}
        query={query}
        onQueryChange={(value) => {
          if (disabled) {
            return
          }
          setQuery(value)
          openPicker()
          closeSubmenu()
        }}
        open={open && !disabled}
        onOpenRequest={openPicker}
        onToggle={() => handleOpenChange(!open)}
        committed={committed}
        recipeKind={field.recipeKind}
        hostId={selectedHost?.hostId ?? null}
        icon={selectedRecipe ? undefined : selectedHost?.icon}
        label={field.label}
        detail={field.detail}
        controlsId={submenu ? `${listId} ${listId}-${submenu}` : listId}
        activeDescendantId={activeDescendantId}
        inputRef={inputRef}
        onKeyDown={handleKeyDown}
        truncateMiddle={truncateMiddle}
        disabled={disabled}
      />
      <PopoverContent
        align={align}
        sideOffset={4}
        wheelScroll
        className={cn(
          'flex w-(--radix-popover-trigger-width) min-w-[min(18rem,var(--radix-popover-content-available-width))] max-w-(--radix-popover-content-available-width) flex-col',
          COMBOBOX_POPOVER_SURFACE
        )}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        // The search anchor is outside Radix content; preserve interactions inside this control.
        onFocusOutside={(event) => {
          if (isWithinComboboxRoot(event.target, ROOT_ATTRIBUTE)) {
            event.preventDefault()
          }
        }}
        onInteractOutside={(event) => {
          if (isWithinComboboxRoot(event.target, ROOT_ATTRIBUTE)) {
            event.preventDefault()
          }
        }}
      >
        {/* @container: narrow menus drop secondary specs. Only options live inside the listbox; the
            pinned Add host row joins it through aria-owns. */}
        <div className="@container flex min-h-0 flex-col">
          {rows.filter((row) => row.kind !== 'add-host' && row.kind !== 'manage-hosts').length ===
          0 ? (
            <p className="flex h-9 items-center justify-center px-2.5 pt-1 text-[13px] leading-4 text-muted-foreground">
              {emptyMessage ??
                t(
                  'auto.components.NewWorkspaceComposerCard.noRunTargets',
                  'No run targets are ready for this project.'
                )}
            </p>
          ) : null}
          <div
            ref={setListNode}
            id={listId}
            role="listbox"
            aria-label={t(
              'auto.components.new.workspace.RunTargetCombobox.listLabel',
              'Run targets'
            )}
            aria-owns={
              [hasAddHost && addHostOptionId, hasManageHosts && manageHostsOptionId]
                .filter(Boolean)
                .join(' ') || undefined
            }
            className="max-h-72 min-h-0 flex-1 overflow-y-auto p-1 scrollbar-sleek"
          >
            <RunTargetRowList
              rows={rows}
              armedKey={armedRow?.key ?? null}
              selectedHostId={selectedRecipe === null ? selectedHostId : null}
              selectedRecipeId={selectedRecipe?.id ?? null}
              matchedRecipes={matchedRecipes}
              recipesOpen={submenu === 'recipes'}
              inSubmenu={inSubmenu}
              optionIdFor={optionIdFor}
              recipesSubmenuArm={submenuArmFor('recipes')}
              orcaCloudAccess={orcaCloud.access}
              orcaCloudPending={orcaCloud.pending}
              onArm={armRow}
              onRecipesOpenChange={(next) =>
                next ? openSubmenu('recipes', false) : closeSubmenu()
              }
              onSelectHost={selectHost}
              onSelectRecipe={selectRecipe}
              onSelectOrcaCloud={orcaCloud.select}
              onOrcaCloudBlockedAction={orcaCloud.runBlockedAction}
              orcaCloudSetupAfterStart={Boolean(onSelectOrcaCloud)}
              orcaCloudUnavailableReason={orcaCloudUnavailableReason}
            />
          </div>
          <HostListOverflowNote hiddenCount={hiddenHostCount} />
          {hasAddHost || hasManageHosts ? (
            <div className="shrink-0 border-t border-border p-1">
              {hasAddHost ? (
                <AddHostSubmenuRow
                  open={submenu === 'add-host'}
                  onOpenChange={(next) => (next ? openSubmenu('add-host', false) : closeSubmenu())}
                  armed={armedRow?.key === RUN_TARGET_ADD_HOST_KEY}
                  armedInSubmenu={inSubmenu && submenu === 'add-host'}
                  optionId={addHostOptionId}
                  submenuArm={submenuArmFor('add-host')}
                  onArm={() => {
                    arm(RUN_TARGET_ADD_HOST_KEY)
                    if (submenu !== 'add-host') {
                      openSubmenu('add-host', false)
                    }
                  }}
                  {...(addSshHost ? { onAddSshHost: addSshHost } : {})}
                  {...(addRemoteServer ? { onAddRemoteServer: addRemoteServer } : {})}
                  {...(addWslDistro ? { onAddWslDistro: addWslDistro } : {})}
                  wslOpenedBy={wslOpenedBy}
                  onWslOpenedByChange={setWslOpenedBy}
                  onWslReturnFocus={() => inputRef.current?.focus()}
                />
              ) : null}
              {hasManageHosts ? (
                <RunTargetManageHostsRow
                  armed={armedRow?.key === RUN_TARGET_MANAGE_HOSTS_KEY}
                  optionId={manageHostsOptionId}
                  onArm={() => armRow(RUN_TARGET_MANAGE_HOSTS_KEY, null)}
                  onSelect={() => activate(RUN_TARGET_MANAGE_HOSTS_KEY)}
                />
              ) : null}
            </div>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  )
}
