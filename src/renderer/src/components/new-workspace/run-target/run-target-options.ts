import type { OrcaHooks } from '#shared/workspace-setup/orca-yaml-hook-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toComposedSearchQuery,
  type ComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { boundHostList } from '@/components/host-picker/bounded-host-list'

export type EphemeralVmRecipeOption = NonNullable<OrcaHooks['environmentRecipes']>[number]

export const RUN_TARGET_ADD_HOST_KEY = 'add-host'
export const RUN_TARGET_MANAGE_HOSTS_KEY = 'manage-hosts'
const RUN_TARGET_RECIPES_KEY = 'per-workspace-env'

export type RunTargetHostOption = {
  id: string
  hostId: ExecutionHostId
  label: string
  fieldLabel?: string
  detail: string
  description?: string
  searchText?: string
  available: boolean
  /** Holds the host's position while a connection changes its availability. */
  group?: 'ready' | 'unavailable'
  icon?: React.ReactNode
  trailing?: (select: () => void) => React.ReactNode
  onSelect?: () => void
  keepOpen?: boolean
}

/** A row in the run-target list. Hosts commit; the last two open a submenu or settings. */
export type RunTargetRowModel =
  | { key: string; kind: 'host'; option: RunTargetHostOption }
  | { key: typeof RUN_TARGET_RECIPES_KEY; kind: 'recipes' }
  | { key: typeof RUN_TARGET_ADD_HOST_KEY; kind: 'add-host' }
  | { key: typeof RUN_TARGET_MANAGE_HOSTS_KEY; kind: 'manage-hosts' }

export function getEphemeralVmLabel(t: Translate = translate): string {
  return t('auto.components.NewWorkspaceComposerCard.ephemeralVm', 'Per-Workspace Environment')
}

function getRecipeCommandDisplay(command: string): string {
  const trimmed = command.trim()
  const quoted = trimmed.match(/^"([^"]+)"/) ?? trimmed.match(/^'([^']+)'/)
  return quoted?.[1] ?? trimmed.split(/\s+/)[0] ?? trimmed
}

function getRecipeDestroyLabel(recipe: EphemeralVmRecipeOption, t: Translate = translate): string {
  if (recipe.destroyDisabled) {
    return t('auto.components.NewWorkspaceComposerCard.destroyDisabled', 'destroy disabled')
  }
  if (recipe.destroy) {
    return t('auto.components.NewWorkspaceComposerCard.destroyConfigured', 'destroy configured')
  }
  return t('auto.components.NewWorkspaceComposerCard.noDestroyConfigured', 'no destroy')
}

export function getRecipeDetail(recipe: EphemeralVmRecipeOption, t?: Translate): string {
  return `${getRecipeCommandDisplay(recipe.create)} · ${getRecipeDestroyLabel(recipe, t)}`
}

const SEARCH_WORD_SEPARATOR = /\s+/

function toSearchWords(query: string): ComposedSearchQuery[] {
  if (query === '') {
    return []
  }
  return [...new Set(query.split(SEARCH_WORD_SEPARATOR))].map((word) => toComposedSearchQuery(word))
}

function matchesAllWords(
  words: readonly ComposedSearchQuery[],
  fields: readonly string[]
): boolean {
  if (words.length === 0) {
    return true
  }
  const foldedFields = fields.filter((field) => field !== '').map((field) => foldSearchText(field))
  return words.every((word) =>
    foldedFields.some((field) => includesComposedSearchText(field, word))
  )
}

/** Show ready hosts first; bound and rank unready hosts, which may include every configured SSH host. */
function buildHostRows(
  hostOptions: readonly RunTargetHostOption[],
  query: string,
  words: readonly ComposedSearchQuery[]
): { rows: RunTargetRowModel[]; hiddenHostCount: number } {
  const hostMatches = (option: RunTargetHostOption): boolean =>
    matchesAllWords(words, [
      option.label,
      option.detail,
      option.searchText ?? option.description ?? ''
    ])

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
    (option) => ({ key: `host:${option.id}`, kind: 'host', option })
  )
  return { rows, hiddenHostCount: needsSetup.hiddenCount }
}

function matchRecipes(
  recipes: readonly EphemeralVmRecipeOption[],
  words: readonly ComposedSearchQuery[],
  t?: Translate
): EphemeralVmRecipeOption[] {
  if (words.length === 0) {
    return [...recipes]
  }
  const ephemeralVmLabel = getEphemeralVmLabel(t)
  return recipes.filter((recipe) =>
    matchesAllWords(words, [recipe.name, ephemeralVmLabel, recipe.description ?? ''])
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

/** Filter host/recipe rows but always keep Add host reachable; other submenus require matching contents. */
export function buildRunTargetRows(
  {
    hostOptions,
    recipes,
    query,
    hasAddHost,
    hasManageHosts = false
  }: {
    hostOptions: readonly RunTargetHostOption[]
    recipes: readonly EphemeralVmRecipeOption[]
    query: string
    hasAddHost: boolean
    hasManageHosts?: boolean
  },
  t?: Translate
): {
  rows: RunTargetRowModel[]
  matchedRecipes: EphemeralVmRecipeOption[]
  /** Hosts the row limit left out; typing narrows them in. */
  hiddenHostCount: number
} {
  const trimmed = foldSearchText(query.trim())
  const words = toSearchWords(trimmed)
  const matchedRecipes = matchRecipes(recipes, words, t)
  const hostRows = buildHostRows(hostOptions, trimmed, words)
  const rows: RunTargetRowModel[] = [
    ...hostRows.rows,
    ...buildSubmenuRows(matchedRecipes.length > 0, hasAddHost, hasManageHosts)
  ]
  return { rows, matchedRecipes, hiddenHostCount: hostRows.hiddenCount }
}
