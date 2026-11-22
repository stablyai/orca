import React, { useCallback, useMemo } from 'react'
import { Popover, PopoverContent } from '@/components/ui/popover'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { isWithinComboboxRoot, useTypeAheadCombobox } from '../type-ahead/use-type-ahead-combobox'
import { COMBOBOX_POPOVER_SURFACE } from '../type-ahead/type-ahead-combobox-styles'
import {
  buildRunTargetRows,
  getRunTargetFieldText,
  getRecipeSubmenuItemKey,
  getRunTargetSubmenuItemKeys,
  closingFirst,
  getRunTargetCurrentRowKey,
  getRunTargetOptionId,
  RUN_TARGET_ADD_HOST_KEY,
  RUN_TARGET_ADD_REMOTE_SERVER_ITEM,
  RUN_TARGET_ADD_SSH_HOST_ITEM,
  type EphemeralVmRecipeOption,
  type RunTargetHostOption,
  type RunTargetSubmenu
} from './run-target-options'
import { AddHostSubmenuRow, type RunTargetSubmenuArm } from './RunTargetSubmenus'
import type { OrcaCloudRunTargetAccess } from '../orca-cloud-run-target-access'
import { useRunTargetSubmenu } from '../use-run-target-submenu'
import { getRunTargetOrcaCloudOffer, useRunTargetOrcaCloud } from '../use-run-target-orca-cloud'
import type { OrcaCloudAvailability } from '../../../../../shared/workspace-setup/orca-yaml-hook-types'
import { handleRunTargetKeyDown } from '../run-target-keyboard'
import RunTargetRowList from './RunTargetRowList'
import RunTargetField from './RunTargetField'
import { HostListOverflowNote } from '@/components/host-picker/HostListOverflowNote'

type RunTargetComboboxProps = {
  hostOptions: readonly RunTargetHostOption[]
  selectedHostId: string | null
  recipes?: readonly EphemeralVmRecipeOption[]
  recipeValue?: string | null
  onRecipeChange?: (recipeId: string | null) => void
  onAddRemoteServer?: () => void
  onAddSshHost?: () => void
  onOpenChange?: (open: boolean) => void
  fieldName?: string
  emptyMessage?: string
  /** The chosen host's name loses its middle rather than its end when it doesn't fit. */
  truncateMiddle?: boolean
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
}

const ROOT_ATTRIBUTE = 'data-run-target-combobox-root'
const NO_RECIPES: readonly EphemeralVmRecipeOption[] = []

/** Match project-picker navigation; Connect must not select its host, and recipe/Add host rows open nested lists. */
export default function RunTargetCombobox({
  hostOptions,
  selectedHostId,
  recipes = NO_RECIPES,
  recipeValue = null,
  onRecipeChange,
  onAddRemoteServer,
  onAddSshHost,
  onOpenChange,
  fieldName,
  emptyMessage,
  truncateMiddle,
  align = 'start',
  orcaCloudAccess: orcaCloudAccessOverride,
  orcaCloudAvailability = 'unavailable',
  onSelectOrcaCloud
}: RunTargetComboboxProps): React.JSX.Element {
  const t = useTranslate()

  const selectedHost = hostOptions.find((option) => option.id === selectedHostId) ?? null
  const selectedRecipe = recipes.find((recipe) => recipe.id === recipeValue) ?? null
  // Opening highlights the committed row, so only one row reads as chosen.
  const currentRowKey = getRunTargetCurrentRowKey(selectedRecipe, selectedHost)

  const hasAddHost = Boolean(onAddSshHost || onAddRemoteServer)
  const orcaCloudOffer = getRunTargetOrcaCloudOffer({
    recipes,
    availability: orcaCloudAvailability,
    override: orcaCloudAccessOverride
  })
  const orcaCloudOffered = orcaCloudOffer !== null
  const deriveRowKeys = useCallback(
    (query: string): string[] =>
      buildRunTargetRows({ hostOptions, recipes, query, hasAddHost, orcaCloudOffered }).rows.map(
        (row) => row.key
      ),
    [hasAddHost, hostOptions, orcaCloudOffered, recipes]
  )
  const combobox = useTypeAheadCombobox(deriveRowKeys, currentRowKey)
  const { query, setQuery, open, setOpen, armedKey, arm, moveArm, inputRef, listId, setListNode } =
    combobox

  const { rows, matchedRecipes, hiddenHostCount } = useMemo(
    () => buildRunTargetRows({ hostOptions, recipes, query, hasAddHost, orcaCloudOffered }),
    [hasAddHost, hostOptions, orcaCloudOffered, query, recipes]
  )
  const submenuItemKeys = useCallback(
    (which: RunTargetSubmenu): string[] =>
      getRunTargetSubmenuItemKeys(which, {
        matchedRecipes,
        hasAddSshHost: Boolean(onAddSshHost),
        hasAddRemoteServer: Boolean(onAddRemoteServer)
      }),
    [matchedRecipes, onAddRemoteServer, onAddSshHost]
  )
  const { submenu, armedItemKey, openSubmenu, closeSubmenu, armItem, moveItemArm, armItemEdge } =
    useRunTargetSubmenu(submenuItemKeys)
  const armedRow = rows.find((row) => row.key === armedKey) ?? rows[0] ?? null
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
    if (!open) {
      setOpen(true)
      onOpenChange?.(true)
    }
  }, [onOpenChange, open, setOpen])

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

  const {
    access: orcaCloudAccess,
    pending: orcaCloudPending,
    runBlockedAction: runOrcaCloudBlockedAction,
    select: selectOrcaCloud
  } = useRunTargetOrcaCloud({
    recipes,
    offer: orcaCloudOffer,
    override: orcaCloudAccessOverride,
    open,
    close,
    selectRecipe,
    ...(onSelectOrcaCloud ? { onSelectOrcaCloud } : {})
  })

  const addSshHost = useMemo(() => closingFirst(close, onAddSshHost), [close, onAddSshHost])
  const addRemoteServer = useMemo(
    () => closingFirst(close, onAddRemoteServer),
    [close, onAddRemoteServer]
  )

  const commitSubmenuItem = useCallback(
    (key: string): void => {
      if (key === RUN_TARGET_ADD_SSH_HOST_ITEM) {
        addSshHost?.()
        return
      }
      if (key === RUN_TARGET_ADD_REMOTE_SERVER_ITEM) {
        addRemoteServer?.()
        return
      }
      const recipe = matchedRecipes.find(
        (candidate) => getRecipeSubmenuItemKey(candidate.id) === key
      )
      if (recipe) {
        selectRecipe(recipe.id)
      }
    },
    [addRemoteServer, addSshHost, matchedRecipes, selectRecipe]
  )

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
        selectOrcaCloud(row.recipe)
        return
      }
      // Keyboard opening moves the arm into the submenu so arrows and Enter reach its rows.
      openSubmenu(row.kind === 'recipes' ? 'recipes' : 'add-host', true)
    },
    [openSubmenu, rows, selectHost, selectOrcaCloud]
  )

  const inSubmenu = submenu !== null && armedItemKey !== null
  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void =>
    handleRunTargetKeyDown(
      event,
      { open, query, submenu, armedItemKey, armedRow },
      {
        setOpen: (next) => (next ? openPicker() : close()),
        moveArm,
        moveItemArm,
        armItemEdge,
        activate,
        commitSubmenuItem,
        closeSubmenu,
        close
      }
    )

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
    onArmItem: armItem
  })
  const activeDescendantKey = inSubmenu ? armedItemKey : (armedRow?.key ?? null)
  const activeDescendantId = activeDescendantKey ? optionIdFor(activeDescendantKey) : undefined
  const addHostOptionId = optionIdFor(RUN_TARGET_ADD_HOST_KEY)

  const field = getRunTargetFieldText(selectedRecipe, selectedHost, t)

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <RunTargetField
        fieldName={fieldName}
        query={query}
        onQueryChange={(value) => {
          setQuery(value)
          openPicker()
          closeSubmenu()
        }}
        open={open}
        onOpenRequest={openPicker}
        onToggle={() => handleOpenChange(!open)}
        committed={committed}
        recipeKind={field.recipeKind}
        hostId={selectedHost?.hostId ?? null}
        label={field.label}
        detail={field.detail}
        controlsId={submenu ? `${listId} ${listId}-${submenu}` : listId}
        activeDescendantId={activeDescendantId}
        inputRef={inputRef}
        onKeyDown={handleKeyDown}
        truncateMiddle={truncateMiddle}
      />
      <PopoverContent
        align={align}
        sideOffset={4}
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
          {rows.filter((row) => row.kind !== 'add-host').length === 0 ? (
            <p className="flex h-8 items-center justify-center px-2 pt-1 text-sm text-muted-foreground">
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
            aria-owns={hasAddHost ? addHostOptionId : undefined}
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
              orcaCloudAccess={orcaCloudAccess}
              orcaCloudPending={orcaCloudPending}
              onArm={(key, nextSubmenu) => {
                arm(key)
                if (nextSubmenu === null) {
                  closeSubmenu()
                } else if (submenu !== nextSubmenu) {
                  openSubmenu(nextSubmenu, false)
                }
              }}
              onRecipesOpenChange={(next) =>
                next ? openSubmenu('recipes', false) : closeSubmenu()
              }
              onSelectHost={selectHost}
              onSelectRecipe={selectRecipe}
              onSelectOrcaCloud={selectOrcaCloud}
              onOrcaCloudBlockedAction={runOrcaCloudBlockedAction}
              orcaCloudSetupAfterStart={Boolean(onSelectOrcaCloud)}
            />
          </div>
          <HostListOverflowNote hiddenCount={hiddenHostCount} />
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
            />
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  )
}
