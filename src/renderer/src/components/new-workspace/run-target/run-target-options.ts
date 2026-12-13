import type { OrcaHooks } from '../../../../../shared/workspace-setup/orca-yaml-hook-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  includesComposedSearchText,
  toComposedSearchQuery,
  type ComposedSearchQuery
} from '../../../../../shared/quick-open/quick-open-path-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { boundHostList } from '@/components/host-picker/bounded-host-list'
import {
  getOrcaCloudDetail,
  isOrcaCloudRecipe,
  matchOrcaCloudRow,
  RUN_TARGET_ORCA_CLOUD_KEY,
  withOrcaCloudRow,
  withoutOrcaCloudRecipes,
  type OrcaCloudRunTargetRow
} from './run-target-options-cloud'

export {
  getOrcaCloudDetail,
  isOrcaCloudRecipe,
  isOrcaCloudSelection,
  ORCA_CLOUD_LABEL,
  RUN_TARGET_ORCA_CLOUD_KEY
} from './run-target-options-cloud'

export type EphemeralVmRecipeOption = NonNullable<OrcaHooks['environmentRecipes']>[number]

export const RUN_TARGET_ADD_HOST_KEY = 'add-host'
export const RUN_TARGET_MANAGE_HOSTS_KEY = 'manage-hosts'
export const RUN_TARGET_RECIPES_KEY = 'per-workspace-env'

/** Submenu item keys, used for keyboard arming and `aria-activedescendant`. */
export const RUN_TARGET_ADD_SSH_HOST_ITEM = 'add-ssh-host'
export const RUN_TARGET_ADD_REMOTE_SERVER_ITEM = 'add-remote-server'

export type RunTargetSubmenu = 'recipes' | 'add-host'

export type RunTargetHostOption = {
  id: string
  hostId: ExecutionHostId
  label: string
  detail: string
  /** Shown on hover when `detail` is a shortened form (a checkout path's folder name). */
  detailTitle?: string
  description?: string
  searchText?: string
  available: boolean
  /** Holds the host's position while a connection changes its availability. */
  group?: 'ready' | 'unavailable'
  icon?: React.ReactNode
  /** `armed`: the row is the keyboard/pointer arm, for actions shown only then. */
  trailing?: (select: () => void, armed: boolean) => React.ReactNode
  onSelect?: () => void
  keepOpen?: boolean
}

/** A row in the run-target list. Hosts and Orca Cloud commit; recipes and Add host open a submenu,
 *  Manage hosts opens settings. */
export type RunTargetRowModel =
  | { key: string; kind: 'host'; option: RunTargetHostOption }
  | OrcaCloudRunTargetRow
  | { key: typeof RUN_TARGET_RECIPES_KEY; kind: 'recipes' }
  | { key: typeof RUN_TARGET_ADD_HOST_KEY; kind: 'add-host' }
  | { key: typeof RUN_TARGET_MANAGE_HOSTS_KEY; kind: 'manage-hosts' }

export function getEphemeralVmLabel(t: Translate = translate): string {
  return t('auto.components.NewWorkspaceComposerCard.customEnvironments', 'Custom environments')
}

export function getRecipeCommandDisplay(command: string): string {
  const trimmed = command.trim()
  const quoted = trimmed.match(/^"([^"]+)"/) ?? trimmed.match(/^'([^']+)'/)
  return quoted?.[1] ?? trimmed.split(/\s+/)[0] ?? trimmed
}

export function getRecipeDestroyLabel(
  recipe: EphemeralVmRecipeOption,
  t: Translate = translate
): string {
  if (recipe.destroyDisabled) {
    return t('auto.components.NewWorkspaceComposerCard.destroyDisabled', 'destroy disabled')
  }
  if (recipe.destroy) {
    return t('auto.components.NewWorkspaceComposerCard.destroyConfigured', 'destroy configured')
  }
  return t('auto.components.NewWorkspaceComposerCard.noDestroyConfigured', 'no destroy')
}

export function getRecipeDetail(recipe: EphemeralVmRecipeOption, t?: Translate): string {
  if (isOrcaCloudRecipe(recipe)) {
    return getOrcaCloudDetail(t)
  }
  // Built-in providers run in-process; their lifecycle strings are labels, not commands to show.
  if (recipe.provider && recipe.description) {
    return recipe.description
  }
  return `${getRecipeCommandDisplay(recipe.create)} · ${getRecipeDestroyLabel(recipe, t)}`
}

export function getRunTargetHostRowKey(option: Pick<RunTargetHostOption, 'id'>): string {
  return `host:${option.id}`
}

/** What the closed field shows for the committed selection. */
export function getRunTargetFieldText(
  selectedRecipe: EphemeralVmRecipeOption | null,
  selectedHost: RunTargetHostOption | null,
  t?: Translate
): { label: string; detail: string; recipeKind: 'orca-cloud' | 'recipe' | null } {
  if (!selectedRecipe) {
    return {
      label: selectedHost?.label ?? '',
      detail: selectedHost?.detail ?? '',
      recipeKind: null
    }
  }
  return {
    label: selectedRecipe.provider
      ? selectedRecipe.name
      : `${getEphemeralVmLabel(t)} / ${selectedRecipe.name}`,
    detail: getRecipeDetail(selectedRecipe, t),
    recipeKind: isOrcaCloudRecipe(selectedRecipe) ? 'orca-cloud' : 'recipe'
  }
}

/** The row that holds the committed selection, armed when the picker opens. */
export function getRunTargetCurrentRowKey(
  selectedRecipe: EphemeralVmRecipeOption | null,
  selectedHost: RunTargetHostOption | null
): string | null {
  if (selectedRecipe) {
    return isOrcaCloudRecipe(selectedRecipe) ? RUN_TARGET_ORCA_CLOUD_KEY : RUN_TARGET_RECIPES_KEY
  }
  return selectedHost ? getRunTargetHostRowKey(selectedHost) : null
}

function matches(haystack: string, query: ComposedSearchQuery): boolean {
  return includesComposedSearchText(haystack.toLowerCase(), query)
}

/** Show ready hosts first; bound and rank unready hosts, which may include every configured SSH host. */
function buildHostRows(
  hostOptions: readonly RunTargetHostOption[],
  query: string
): { rows: RunTargetRowModel[]; hiddenHostCount: number } {
  const searchQuery = toComposedSearchQuery(query)
  const hostMatches = (option: RunTargetHostOption): boolean =>
    query === '' ||
    matches(option.label, searchQuery) ||
    matches(option.detail, searchQuery) ||
    matches(option.searchText ?? option.description ?? '', searchQuery)

  const isReadyGroup = (option: RunTargetHostOption): boolean =>
    option.group ? option.group === 'ready' : option.available
  const ready = hostOptions.filter((option) => isReadyGroup(option) && hostMatches(option))
  const needsSetup = boundHostList(
    hostOptions
      .filter((option) => !isReadyGroup(option) && hostMatches(option))
      .map((option) => ({
        id: option.id,
        label: option.label,
        searchText: `${option.detail}\n${option.searchText ?? option.description ?? ''}`,
        option
      })),
    // Why the query again: ranks an exact name first so typing it always reaches the host.
    { query }
  )
  const rows: RunTargetRowModel[] = [...ready, ...needsSetup.shown.map(({ option }) => option)].map(
    (option) => ({ key: getRunTargetHostRowKey(option), kind: 'host', option })
  )
  return { rows, hiddenHostCount: needsSetup.hiddenCount }
}

function matchRecipes(
  recipes: readonly EphemeralVmRecipeOption[],
  query: string,
  t?: Translate
): EphemeralVmRecipeOption[] {
  const searchQuery = toComposedSearchQuery(query)
  return recipes.filter(
    (recipe) =>
      query === '' ||
      matches(recipe.name, searchQuery) ||
      matches(getEphemeralVmLabel(t), searchQuery) ||
      matches(recipe.description ?? '', searchQuery)
  )
}

function buildSubmenuRows(
  hasRecipes: boolean,
  hasAddHost: boolean,
  hasManageHosts: boolean
): RunTargetRowModel[] {
  const rows: RunTargetRowModel[] = []
  if (hasRecipes) {
    rows.push({ key: RUN_TARGET_RECIPES_KEY, kind: 'recipes' })
  }
  if (hasAddHost) {
    rows.push({ key: RUN_TARGET_ADD_HOST_KEY, kind: 'add-host' })
  }
  if (hasManageHosts) {
    rows.push({ key: RUN_TARGET_MANAGE_HOSTS_KEY, kind: 'manage-hosts' })
  }
  return rows
}

/** Keys of a submenu's rows in display order, for keyboard arming. */
export function getRunTargetSubmenuItemKeys(
  submenu: RunTargetSubmenu,
  {
    matchedRecipes,
    hasAddSshHost,
    hasAddRemoteServer
  }: {
    matchedRecipes: readonly EphemeralVmRecipeOption[]
    hasAddSshHost: boolean
    hasAddRemoteServer: boolean
  }
): string[] {
  if (submenu === 'recipes') {
    return matchedRecipes.map((recipe) => getRecipeSubmenuItemKey(recipe.id))
  }
  return [
    ...(hasAddSshHost ? [RUN_TARGET_ADD_SSH_HOST_ITEM] : []),
    ...(hasAddRemoteServer ? [RUN_TARGET_ADD_REMOTE_SERVER_ITEM] : [])
  ]
}

/** Stable per row and submenu item, so `aria-activedescendant` changes whenever the arm moves. */
export function getRunTargetOptionId(listId: string, key: string): string {
  return `${listId}-opt-${encodeURIComponent(key)}`
}

export function getRecipeSubmenuItemKey(recipeId: string): string {
  return `recipe:${recipeId}`
}

/** Filter host/recipe rows but always keep Add host reachable; other submenus require matching contents. */
export function buildRunTargetRows(
  {
    hostOptions,
    recipes,
    query,
    hasAddHost,
    hasManageHosts = false,
    orcaCloudOffered = false
  }: {
    hostOptions: readonly RunTargetHostOption[]
    recipes: readonly EphemeralVmRecipeOption[]
    query: string
    hasAddHost: boolean
    hasManageHosts?: boolean
    /** Show the Orca Cloud row (sign-in or upsell) even when the account has no Orca Cloud recipe. */
    orcaCloudOffered?: boolean
  },
  t?: Translate
): {
  rows: RunTargetRowModel[]
  matchedRecipes: EphemeralVmRecipeOption[]
  /** Hosts the row limit left out; typing narrows them in. */
  hiddenHostCount: number
} {
  const trimmed = query.trim().toLowerCase()
  const orcaCloud = matchOrcaCloudRow(recipes, orcaCloudOffered, trimmed, t)
  const matchedRecipes = matchRecipes(withoutOrcaCloudRecipes(recipes), trimmed, t)
  const hostRows = buildHostRows(hostOptions, trimmed)
  const rows: RunTargetRowModel[] = [
    ...withOrcaCloudRow(hostRows.rows, orcaCloud),
    ...buildSubmenuRows(matchedRecipes.length > 0, hasAddHost, hasManageHosts)
  ]
  return { rows, matchedRecipes, hiddenHostCount: hostRows.hiddenHostCount }
}

/** Add-host actions open dialogs, so the picker closes before they run. */
export function closingFirst(
  close: () => void,
  action: (() => void) | undefined
): (() => void) | undefined {
  return action
    ? () => {
        close()
        action()
      }
    : undefined
}
